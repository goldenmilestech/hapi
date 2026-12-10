import { describe, expect, it } from 'vitest'
import remarkStripCjkAutolink from '@/lib/remark-strip-cjk-autolink'

/**
 * Unit tests for the remark-strip-cjk-autolink plugin.
 *
 * We test the tree-transform function directly by feeding it MDAST
 * structures that remark-gfm would produce for auto-linked URLs.
 */
describe('remarkStripCjkAutolink', () => {
    const transform = remarkStripCjkAutolink()

    function makeAutolink(url: string) {
        return {
            type: 'root',
            children: [
                {
                    type: 'paragraph',
                    children: [
                        { type: 'text', value: 'See ' },
                        {
                            type: 'link',
                            url,
                            children: [{ type: 'text', value: url }]
                        }
                    ]
                }
            ]
        }
    }

    it('strips trailing fullwidth comma from URL', () => {
        const tree = makeAutolink('https://example.com/path，')
        transform(tree)

        const paragraph = tree.children[0]
        const link = paragraph.children[1]
        expect(link.url).toBe('https://example.com/path')
        expect(link.children![0].value).toBe('https://example.com/path')

        // Punctuation moved to a new text node after the link
        const punct = paragraph.children[2]
        expect(punct.type).toBe('text')
        expect(punct.value).toBe('，')
    })

    it('strips trailing ideographic full stop', () => {
        const tree = makeAutolink('https://example.com。')
        transform(tree)

        const paragraph = tree.children[0]
        const link = paragraph.children[1]
        expect(link.url).toBe('https://example.com')
        expect(paragraph.children[2].value).toBe('。')
    })

    it('strips multiple trailing CJK punctuation characters', () => {
        const tree = makeAutolink('https://example.com，。')
        transform(tree)

        const paragraph = tree.children[0]
        const link = paragraph.children[1]
        expect(link.url).toBe('https://example.com')
        expect(paragraph.children[2].value).toBe('，。')
    })

    it('does not modify URLs without CJK trailing punctuation', () => {
        const tree = makeAutolink('https://example.com/path')
        transform(tree)

        const link = tree.children[0].children[1]
        expect(link.url).toBe('https://example.com/path')
        // No extra node inserted
        expect(tree.children[0].children.length).toBe(2)
    })

    it('does not strip CJK characters that are part of the URL path', () => {
        const tree = makeAutolink('https://example.com/路径/page')
        transform(tree)

        const link = tree.children[0].children[1]
        expect(link.url).toBe('https://example.com/路径/page')
        expect(tree.children[0].children.length).toBe(2)
    })

    it('strips an unmatched fullwidth closing paren', () => {
        // Prose wraps the URL: 飞书文档（https://…）. The opener sits outside
        // the link, so the closer must not stay inside the href.
        const tree = makeAutolink('https://example.com/路径）')
        transform(tree)

        const paragraph = tree.children[0]
        const link = paragraph.children[1]
        expect(link.url).toBe('https://example.com/路径')
        expect(paragraph.children[2].value).toBe('）')
    })

    it('cuts the link before a closing paren followed by prose', () => {
        const tree = makeAutolink('https://example.com/doc）后续')
        transform(tree)

        const paragraph = tree.children[0]
        expect(paragraph.children[1].url).toBe('https://example.com/doc')
        expect(paragraph.children[2].value).toBe('）后续')
    })

    it('cuts the link before an unmatched ASCII close paren followed by prose', () => {
        const tree = makeAutolink('https://example.com/doc)后续')
        transform(tree)

        const paragraph = tree.children[0]
        expect(paragraph.children[1].url).toBe('https://example.com/doc')
        expect(paragraph.children[2].value).toBe(')后续')
    })

    it('strips sentence-ending punctuation followed by closing bracket', () => {
        const tree = makeAutolink('https://example.com/path。）')
        transform(tree)

        const paragraph = tree.children[0]
        const link = paragraph.children[1]
        expect(link.url).toBe('https://example.com/path')
        expect(paragraph.children[2].value).toBe('。）')
    })

    it('cuts the link before CJK punctuation that starts prose', () => {
        const tree = makeAutolink('https://github.com/farfarfar-away/frontend-dp/pull/1417，base rc')
        transform(tree)

        const paragraph = tree.children[0]
        const link = paragraph.children[1]
        expect(link.url).toBe('https://github.com/farfarfar-away/frontend-dp/pull/1417')
        expect(link.children![0].value).toBe('https://github.com/farfarfar-away/frontend-dp/pull/1417')
        expect(paragraph.children[2].value).toBe('，base rc')
    })

    it('cuts the link before an unbalanced opening fullwidth paren', () => {
        // Regression: GFM swallows `（base` into the URL when Chinese prose is
        // glued to the end of a link, so the anchor opened a broken href.
        const tree = makeAutolink(
            'https://github.com/farfarfar-away/frontend-dp/pull/1417（base rc，当前 MERGEABLE，3 个检查在跑）'
        )
        transform(tree)

        const paragraph = tree.children[0]
        const link = paragraph.children[1]
        expect(link.url).toBe('https://github.com/farfarfar-away/frontend-dp/pull/1417')
        expect(link.children![0].value).toBe('https://github.com/farfarfar-away/frontend-dp/pull/1417')
        expect(paragraph.children[2].value).toBe('（base rc，当前 MERGEABLE，3 个检查在跑）')
    })

    it('cuts the link before an unbalanced opening ASCII paren', () => {
        const tree = makeAutolink('https://example.com/1417(base rc')
        transform(tree)

        const paragraph = tree.children[0]
        expect(paragraph.children[1].url).toBe('https://example.com/1417')
        expect(paragraph.children[2].value).toBe('(base rc')
    })

    it('cuts the link before a CJK opening bracket even when balanced', () => {
        // Chinese prose glues parentheticals straight onto links; the bracket
        // pair is part of the sentence, not of the URL.
        const tree = makeAutolink('https://example.com/path（已合并，见评论）')
        transform(tree)

        const paragraph = tree.children[0]
        expect(paragraph.children[1].url).toBe('https://example.com/path')
        expect(paragraph.children[2].value).toBe('（已合并，见评论）')
    })

    it('keeps balanced ASCII parens inside the URL', () => {
        const tree = makeAutolink('https://en.wikipedia.org/wiki/Foo_(bar)')
        transform(tree)

        const paragraph = tree.children[0]
        expect(paragraph.children[1].url).toBe('https://en.wikipedia.org/wiki/Foo_(bar)')
        expect(paragraph.children.length).toBe(2)
    })

    it('strips a closing quote that prose wraps around the URL', () => {
        const tree = makeAutolink('https://example.com/path”')
        transform(tree)

        const paragraph = tree.children[0]
        expect(paragraph.children[1].url).toBe('https://example.com/path')
        expect(paragraph.children[2].value).toBe('”')
    })

    it('trims www autolinks whose URL carries the http:// prefix', () => {
        const text = 'www.example.com/a，后续'
        const tree = {
            type: 'root',
            children: [
                {
                    type: 'paragraph',
                    children: [
                        {
                            type: 'link',
                            url: `http://${text}`,
                            children: [{ type: 'text', value: text }]
                        }
                    ]
                }
            ]
        }
        transform(tree)

        const paragraph = tree.children[0]
        expect(paragraph.children[0].url).toBe('http://www.example.com/a')
        expect(paragraph.children[0].children![0].value).toBe('www.example.com/a')
        expect((paragraph.children[1] as { value?: string }).value).toBe('，后续')
    })

    it('does not modify explicit markdown links', () => {
        // Explicit markdown link: [click here](https://example.com/path）)
        // The link text differs from the URL, so it's not an autolink
        const tree = {
            type: 'root',
            children: [
                {
                    type: 'paragraph',
                    children: [
                        {
                            type: 'link',
                            url: 'https://example.com/path）',
                            children: [{ type: 'text', value: 'click here' }]
                        }
                    ]
                }
            ]
        }
        transform(tree)

        const link = tree.children[0].children[0]
        expect(link.url).toBe('https://example.com/path）')
        expect(tree.children[0].children.length).toBe(1)
    })
})
