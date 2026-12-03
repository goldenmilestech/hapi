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
 *   - CJK sentence punctuation / quotes (`，。、；：！？．…—“”‘’`), which
 *     always end the URL and start prose.
 *   - A CJK opening bracket (`（【「『《〈`): raw fullwidth brackets inside a
 *     URL are rare, while Chinese prose glues them straight onto a link
 *     (`…/1417（已合并，见评论）`). An unbalanced ASCII `(` is also a cut
 *     point, but balanced ASCII pairs stay — `Foo_(bar)` is a real URL shape.
 *
 * Closing brackets on their own are never stripped (#486): a URL may
 * legitimately end with `）`. Trailing sentence punctuation followed by
 * closers (`。）`) is still moved out of the link by the punctuation rule.
 */

// CJK / fullwidth sentence-ending punctuation and quotes that should never be
// part of an auto-linked URL. Quotes are included because prose often wraps a
// bare URL directly: “https://example.com” — GFM would swallow the closing ”.
const CJK_SENTENCE_PUNCT = /[，。、；：！？．…—“”‘’]/

const CJK_OPEN_BRACKET = /[（【「『《〈]/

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

/** First index where an autolink must stop, or -1 when the whole value is URL. */
function findAutolinkCut(value: string): number {
    let cut = value.search(CJK_SENTENCE_PUNCT)
    const cjkOpen = value.search(CJK_OPEN_BRACKET)
    if (cjkOpen >= 0 && (cut < 0 || cjkOpen < cut)) cut = cjkOpen
    const asciiOpen = firstUnmatchedOpener(value, '(', ')')
    if (asciiOpen >= 0 && (cut < 0 || asciiOpen < cut)) cut = asciiOpen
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
