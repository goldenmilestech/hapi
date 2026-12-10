/**
 * Remark plugin that keeps CJK prose out of auto-linked URLs.
 *
 * `remark-gfm` auto-links bare URLs but scans each one until the next
 * whitespace, and its boundary detection only understands ASCII punctuation.
 * Chinese prose has no spaces, so a URL written directly against it —
 * `…/pull/1417（base rc，当前…` — is swallowed into the link: the anchor's
 * href and label end with `（base`, and clicking it leads to a broken URL.
 *
 * This plugin walks the MDAST after `remark-gfm` (and after
 * `remarkNonHttpsAutolink`, so its links are covered too) and trims every
 * autolink at the first character that cannot belong to it:
 *
 *   - CJK sentence punctuation / quotes / fullwidth symbols (`，。、；：！？．…—“”‘’`
 *     `～＃＠％＆＊＝｜＼／＜＞￥＋－`), which always end the URL and start prose.
 *   - A CJK opening bracket (`（【「『《〈`): raw fullwidth brackets inside a
 *     URL are rare, while Chinese prose glues them straight onto a link
 *     (`…/1417（已合并，见评论）`).
 *   - A bracket that is unbalanced inside the link span: an ASCII `(` with no
 *     closer (`…/1417(base rc`), or a closer whose opener lives outside the
 *     link — prose wraps URLs in parentheses (`（https://…）`) or continues
 *     after one (`…/1417）后续`). Balanced pairs stay part of the URL:
 *     `Foo_(bar)` and IPv6 hosts (`http://[::1]/`) are real URL shapes. A
 *     balanced ASCII pair whose contents are CJK (`…/path(说明)`) is prose.
 *   - ASCII sentence punctuation directly followed by CJK prose, with no
 *     space between (`…/path,然后`, `…/path.中文`). ASCII that URL structure
 *     uses (`?q=x`, `:8080`, `'s`) is kept.
 *   - A CJK letter glued directly to an ASCII alphanumeric (`…/path后续`,
 *     `…?q=abc然后`). Raw CJK paths keep their characters after a delimiter
 *     (`…/wiki/北京`, `…?wd=北京`).
 *
 * Everything after the first `?` or `#` is additionally URL-first: query
 * parameters and fragments may legally carry raw CJK (`?q=abc中文`,
 * `?wd=你好，世界`, `#北京`), so inside them only a trailing run of sentence
 * punctuation is stripped (`?q=1。`) — mid-value punctuation stays.
 *
 * Characters deliberately NOT treated as boundaries: ASCII that URLs use
 * (`? & = % + - _ ~ # @ / $`), `·` (real in Wikipedia-style CJK paths such
 * as `/wiki/迈克尔·乔丹`), and exotic punctuation blocks (vertical forms,
 * halfwidth katakana, fullwidth alphanumerics) that chat prose does not glue
 * to links.
 *
 * The balance check refines #486: that fix kept every bare closing bracket
 * as a potential URL character, but a closer with no opener inside the link
 * belongs to the surrounding prose and must not stay in the href.
 */

// CJK / fullwidth sentence-ending punctuation, quotes and symbols that should
// never be part of an auto-linked URL. Quotes are included because prose often
// wraps a bare URL directly: “https://example.com” — GFM would swallow the
// closing ”. Fullwidth symbol variants (＃＠％…) are what a Chinese IME types;
// URLs carry their ASCII counterparts only.
const CJK_SENTENCE_PUNCT_CHARS = '，。、；：！？．…—–〜～＃＠％＆＊＝｜＼／＜＞￥＋－＂＇“”‘’｡､'
const CJK_SENTENCE_PUNCT = new RegExp(`[${CJK_SENTENCE_PUNCT_CHARS}]`)
// A punctuation run that trails the whole span (`…?q=1。`) is prose; the same
// character in the middle of a query value (`…?wd=你好，世界`) is URL content.
const TRAILING_SENTENCE_PUNCT = new RegExp(`^[${CJK_SENTENCE_PUNCT_CHARS}]+$`)

const CJK_OPEN_BRACKET = /[（【「『《〈]/

// Bracket pairs used for balance detection. A bracket that is unbalanced
// inside the link span belongs to the surrounding prose, not the URL.
const BRACKET_PAIRS: ReadonlyArray<readonly [open: string, close: string]> = [
    ['(', ')'],
    ['[', ']'],
    ['{', '}'],
    ['<', '>'],
    ['（', '）'],
    ['【', '】'],
    ['「', '」'],
    ['『', '』'],
    ['《', '》'],
    ['〈', '〉'],
    ['〔', '〕'],
    ['〖', '〗'],
]

// ASCII sentence punctuation glued to CJK prose (`…/path,然后`) is a
// boundary; the same characters followed by ASCII stay (`?q=x`, `:8080`,
// `'s`) because they can be genuine URL structure.
const ASCII_PROSE_PUNCT = /[,.;:!?'"]/

// Any CJK / fullwidth character — Han, kana, hangul, CJK punctuation.
const CJK_CHAR = /[　-〿぀-ヿ㐀-䶿一-鿿가-힯豈-﫿＀-￯]/

// CJK letters only (no punctuation): a letter glued to an ASCII alphanumeric
// starts prose; after a URL delimiter (`/`, `=`, `&`, `#`, …) it can be part
// of a raw CJK path or query.
const CJK_LETTER = /[぀-ヿ㐀-䶿一-鿿가-힯豈-﫿]/

const ASCII_ALNUM = /[A-Za-z0-9]/

// ASCII bracket pairs outside a query: a balanced pair whose contents are CJK
// is prose (`…/path(说明)`), while real URL pairs carry ASCII (`Foo_(bar)`).
const ASCII_BRACKET_PAIRS: ReadonlyArray<readonly [open: string, close: string]> = [
    ['(', ')'],
    ['[', ']'],
    ['{', '}'],
]

const ASCII_CLOSER = /[)\]}]/

// Link shapes `remark-gfm` produces for bare autolinks: the URL either equals
// the link text or prefixes it with http(s):// (`www.` literals) or mailto:
// (e-mail literals). Explicit markdown links that happen to use the URL as the
// label are treated the same way — the cut only fires on prose punctuation,
// which is never a real link target.
const AUTOLINK_URL_PREFIXES = new Set(['', 'http://', 'https://', 'mailto:'])

interface MdastNode {
    type: string
    url?: string
    value?: string
    children?: MdastNode[]
}

/** Index of the leftmost opener that is never closed inside `value`, or -1. */
function firstUnmatchedOpener(value: string, open: string, close: string): number {
    const openers: number[] = []
    for (let i = 0; i < value.length; i++) {
        if (value[i] === open) {
            openers.push(i)
            continue
        }
        if (value[i] === close && openers.length > 0) openers.pop()
    }
    return openers.length > 0 ? openers[0]! : -1
}

/** Index of the leftmost closer that has no opener before it, or -1. */
function firstUnmatchedCloser(value: string, open: string, close: string): number {
    let depth = 0
    for (let i = 0; i < value.length; i++) {
        if (value[i] === open) {
            depth++
            continue
        }
        if (value[i] === close) {
            if (depth === 0) return i
            depth--
        }
    }
    return -1
}

/** Leftmost opener of a balanced pair whose contents contain CJK, or -1. */
function firstCjkBalancedPair(value: string, open: string, close: string): number {
    const openers: number[] = []
    let first = -1
    for (let i = 0; i < value.length; i++) {
        if (value[i] === open) {
            openers.push(i)
            continue
        }
        if (value[i] === close && openers.length > 0) {
            const start = openers.pop()!
            if (CJK_CHAR.test(value.slice(start + 1, i))) {
                first = first < 0 ? start : Math.min(first, start)
            }
        }
    }
    return first
}

/** Index where the query or fragment starts (first `?` or `#`), or -1. */
function findQueryStart(value: string): number {
    const query = value.indexOf('?')
    const fragment = value.indexOf('#')
    if (query < 0) return fragment
    if (fragment < 0) return query
    return Math.min(query, fragment)
}

/** First index where an autolink must stop, or -1 when the whole value is URL. */
function findAutolinkCut(value: string): number {
    // Raw CJK is legitimate inside a query or fragment (`?wd=北京`,
    // `?q=abc中文`, `?wd=你好，世界`, `#北京`). From `?`/`#` onward the URL
    // keeps CJK letters and mid-value punctuation; only a sentence
    // punctuation run that trails the whole span is stripped.
    const queryAt = findQueryStart(value)
    const insideQuery = (index: number) => queryAt >= 0 && index >= queryAt

    let cut = -1
    const consider = (index: number) => {
        if (index >= 0 && (cut < 0 || index < cut)) cut = index
    }

    for (let i = 0; i < value.length; i++) {
        if (!CJK_SENTENCE_PUNCT.test(value[i]!)) continue
        if (insideQuery(i) && !TRAILING_SENTENCE_PUNCT.test(value.slice(i))) continue
        consider(i)
        break
    }
    const cjkOpen = value.search(CJK_OPEN_BRACKET)
    if (cjkOpen >= 0 && !insideQuery(cjkOpen)) consider(cjkOpen)
    for (const [open, close] of BRACKET_PAIRS) {
        consider(firstUnmatchedOpener(value, open, close))
        consider(firstUnmatchedCloser(value, open, close))
    }
    // ASCII punctuation followed directly by CJK prose: `…/path,然后`.
    // Inside a query it can be a value separator (`?q=a,b中文`).
    for (let i = 0; i < value.length - 1; i++) {
        if (ASCII_PROSE_PUNCT.test(value[i]!) && CJK_CHAR.test(value[i + 1]!)) {
            if (!insideQuery(i)) consider(i)
            break
        }
    }
    // CJK letters glued to an ASCII alphanumeric: `…/path后续`. Inside a
    // query the glued letters are a raw parameter value (`?q=abc中文`).
    for (let i = 1; i < value.length; i++) {
        if (CJK_LETTER.test(value[i]!) && ASCII_ALNUM.test(value[i - 1]!)) {
            if (!insideQuery(i)) consider(i)
            break
        }
    }
    // A balanced ASCII pair whose contents are CJK is a prose parenthetical
    // (`…/path(说明)`); URL pairs carry ASCII (`Foo_(bar)`). Query values may
    // carry either (`?q=a(北京)`), so only outside the query.
    for (const [open, close] of ASCII_BRACKET_PAIRS) {
        const pair = firstCjkBalancedPair(value, open, close)
        if (pair >= 0 && !insideQuery(pair)) consider(pair)
    }
    // CJK letters glued after a balanced ASCII closer: `…/Foo_(bar)后续`.
    for (let i = 1; i < value.length; i++) {
        if (
            CJK_LETTER.test(value[i]!)
            && ASCII_CLOSER.test(value[i - 1]!)
            && !insideQuery(i)
        ) {
            consider(i)
            break
        }
    }
    return cut
}

/**
 * Trim one autolink at the first prose boundary. Only links whose label is the
 * URL itself (optionally with the autolink prefix) are touched; explicit
 * markdown links with custom labels are left alone.
 */
function trimAutolink(link: MdastNode, siblings: MdastNode[], index: number): void {
    const url = link.url
    if (typeof url !== 'string') return
    if (link.children?.length !== 1) return
    const textChild = link.children[0]
    if (textChild?.type !== 'text' || typeof textChild.value !== 'string') return

    const text = textChild.value
    const prefix = url.endsWith(text) ? url.slice(0, url.length - text.length) : null
    if (prefix === null || !AUTOLINK_URL_PREFIXES.has(prefix)) return

    const cut = findAutolinkCut(text)
    if (cut <= 0) return

    const kept = text.slice(0, cut)
    link.url = prefix + kept
    textChild.value = kept
    // Prose after the URL must stay outside the link.
    siblings.splice(index + 1, 0, { type: 'text', value: text.slice(cut) })
}

function visitLinks(node: MdastNode): void {
    if (!node.children) return

    for (let i = 0; i < node.children.length; i++) {
        const child = node.children[i]
        if (child.type === 'link' && typeof child.url === 'string') {
            trimAutolink(child, node.children, i)
        }
        // Recurse into children (quotes, list items, …).
        visitLinks(child)
    }
}

export default function remarkStripCjkAutolink() {
    return (tree: MdastNode) => {
        visitLinks(tree)
    }
}
