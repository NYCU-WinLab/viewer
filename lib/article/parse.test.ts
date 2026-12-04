import { expect, test } from "bun:test"

import { captionKey, mentionsOf, parseArticle } from "@/lib/article/parse"

// A made-up two-column paper, written the way the OCR writes one.
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString("base64")
const pages = [
  {
    index: 0,
    markdown: `# A Made-Up Paper

## I. INTRODUCTION

Packets wait in a queue [1], [3]. As Fig. 1 shows, the queue grows when the
link is

![](data:image/jpeg;base64,${jpeg})

Fig. 1: A queue that grows.

slow, and Table II lists the delays.

3.2.1 A Subsection Without Marks

The model is
$$
d = \\frac{q}{c}\\tag{1}
$$
where $q$ is the queue.`,
  },
  {
    index: 1,
    markdown: `TABLE II: Delays per link.

| Link | Delay |
| --- | --- |
| A | 3 ms |

<small><span class="docvortex-page-footnote">$^{1}$ A footnote.</span></small>

## REFERENCES

[1] A. Author, "Queues," 2020.

[3] B. Author, "More queues," 2021.`,
  },
]

test("blocks come out in reading order with their kinds", () => {
  const { blocks, images } = parseArticle(pages, "v1-fig")
  expect(blocks.map((b) => b.kind)).toEqual([
    "heading",
    "heading",
    "paragraph",
    "figure",
    "heading",
    "paragraph",
    "equation",
    "paragraph",
    "figure",
    "note",
    "heading",
    "reference",
    "reference",
  ])
  expect(images).toHaveLength(1)
  expect(images[0].name).toBe("v1-fig-1.jpg")
})

test("a paragraph cut by a figure is joined, with its mentions", () => {
  const { blocks } = parseArticle(pages, "v1-fig")
  const paragraph = blocks.find((b) => b.kind === "paragraph")!
  expect(paragraph.kind === "paragraph" && paragraph.text).toContain(
    "the link is slow, and Table II"
  )
  expect(paragraph.kind === "paragraph" && paragraph.mentions).toEqual([
    "fig:1",
    "tab:2",
  ])
})

test("captions take their figure's image or their table", () => {
  const { blocks } = parseArticle(pages, "v1-fig")
  const [figure, table] = blocks.filter((b) => b.kind === "figure")
  expect(figure.kind === "figure" && figure.key).toBe("fig:1")
  expect(figure.kind === "figure" && figure.images).toEqual(["v1-fig-1.jpg"])
  expect(table.kind === "figure" && table.key).toBe("tab:2")
  expect(table.kind === "figure" && table.table).toContain("| A | 3 ms |")
})

test("headings get levels from their numbers, marked or not", () => {
  const { blocks } = parseArticle(pages, "v1-fig")
  const levels = blocks.flatMap((b) =>
    b.kind === "heading" ? [[b.text, b.level]] : []
  )
  expect(levels).toEqual([
    ["A Made-Up Paper", 1],
    ["I. INTRODUCTION", 1],
    ["3.2.1 A Subsection Without Marks", 3],
    ["REFERENCES", 1],
  ])
})

test("references keep their numbers", () => {
  const { blocks } = parseArticle(pages, "v1-fig")
  const numbers = blocks.flatMap((b) =>
    b.kind === "reference" ? [b.number] : []
  )
  expect(numbers).toEqual([1, 3])
})

test("an image that is not a JPEG or a PNG is dropped", () => {
  const fake = Buffer.from("<svg/>").toString("base64")
  const { images } = parseArticle(
    [{ index: 0, markdown: `![](data:image/jpeg;base64,${fake})` }],
    "v1-fig"
  )
  expect(images).toHaveLength(0)
})

test("mentions read ranges, pairs and roman numerals", () => {
  expect(mentionsOf("Fig. 3(a) and 3(b)")).toEqual(["fig:3"])
  expect(mentionsOf("Figures 2 and 4, Tables 1-3")).toEqual([
    "fig:2",
    "fig:4",
    "tab:1",
    "tab:2",
    "tab:3",
  ])
  expect(mentionsOf("see Table IV")).toEqual(["tab:4"])
})

test("captions read Fig., Figure and TABLE", () => {
  expect(captionKey("Fig. 2: Proposed")).toBe("fig:2")
  expect(captionKey("Figure 10. Results")).toBe("fig:10")
  expect(captionKey("TABLE III: Delays")).toBe("tab:3")
  expect(captionKey("Figures show that")).toBeNull()
})

test("an equation over several lines keeps its first and last lines", () => {
  const { blocks } = parseArticle(
    [{ index: 0, markdown: "$$a + b\n= c$$\n\nThe rest follows." }],
    "v1-fig"
  )
  expect(blocks.map((b) => b.kind)).toEqual(["equation", "paragraph"])
  expect(blocks[0]).toMatchObject({ tex: "a + b\n= c" })
})

test("math with < and > is not read as HTML", () => {
  const { blocks } = parseArticle(
    [
      {
        index: 0,
        markdown: "If $x < y$ and $z > w$, the bound <b>holds</b>.",
      },
    ],
    "v1-fig"
  )
  expect(blocks[0]).toMatchObject({
    text: "If $x < y$ and $z > w$, the bound holds.",
  })
})

test("ordinary words after figure and table are not mentions", () => {
  expect(mentionsOf("This figure is clear; the table includes all.")).toEqual(
    []
  )
  expect(mentionsOf("FIGURE IS NOT A NUMBER")).toEqual([])
})

test("a sentence that starts with Figures 1-3 is not a caption", () => {
  expect(captionKey("Figures 1-3 show the latency.")).toBeNull()
  expect(captionKey("Fig. 1.5 illustrates the setup.")).toBeNull()
  expect(captionKey("Fig. 1. Setup.")).toBe("fig:1")
  expect(captionKey("Fig. 2:Setup.")).toBe("fig:2")
})

test("a page with a huge run of table rows parses fast", () => {
  const markdown = `<table>${"<tr><td>a</td></tr>".repeat(50_000)}`
  const started = performance.now()
  parseArticle([{ index: 0, markdown }], "v1-fig")
  expect(performance.now() - started).toBeLessThan(1000)
})

test("a page with a huge run of image or tag openers parses fast", () => {
  for (const run of ["![", "<p", "![](", "![](data:image/png;base64,"]) {
    const markdown = run.repeat(200_000 / run.length)
    const started = performance.now()
    parseArticle([{ index: 0, markdown }], "v1-fig")
    expect(performance.now() - started).toBeLessThan(1000)
  }
})

test("a short sentence before a figure stays body text", () => {
  const { blocks } = parseArticle(
    [
      {
        index: 0,
        markdown: `We measure packet loss

![](data:image/jpeg;base64,${jpeg})

Fig. 1: Loss over time.

using a trace.`,
      },
    ],
    "x"
  )
  const text = blocks.flatMap((b) => (b.kind === "paragraph" ? [b.text] : []))
  expect(text.join(" ")).toContain("We measure packet loss")
  expect(text.join(" ")).toContain("using a trace.")
})

test("a caption-first table does not take the table before it", () => {
  const { blocks } = parseArticle(
    [
      {
        index: 0,
        markdown: `| A | B |
| --- | --- |
| 1 | 2 |

Table 2: Rates.

| C | D |
| --- | --- |
| 3 | 4 |`,
      },
    ],
    "x"
  )
  const figures = blocks.flatMap((b) => (b.kind === "figure" ? [b] : []))
  expect(figures.length).toBe(2)
  expect(figures[0].caption).toBe("")
  expect(figures[0].table).toContain("| A | B |")
  expect(figures[1].caption).toBe("Table 2: Rates.")
  expect(figures[1].table).toContain("| C | D |")
})

test("a fence or equation with a huge run of spaces parses fast", () => {
  for (const open of ["```", "$$"]) {
    const markdown = `${open}\n${" ".repeat(200_000)}x\n${open}`
    const started = performance.now()
    const { blocks } = parseArticle([{ index: 0, markdown }], "v1-fig")
    expect(performance.now() - started).toBeLessThan(1000)
    expect(blocks.length).toBe(1)
  }
})

test("a long run of joined chunks parses fast and keeps its mentions", () => {
  const markdown = Array(20_000).fill("a fig 1 b,").join("\n\n")
  const started = performance.now()
  const { blocks } = parseArticle([{ index: 0, markdown }], "v1-fig")
  expect(performance.now() - started).toBeLessThan(1000)
  expect(blocks.length).toBe(1)
  const block = blocks[0]
  expect(block.kind === "paragraph" && block.mentions).toEqual(["fig:1"])
})

test("many separate paragraphs parse fast", () => {
  const markdown = Array(40_000).fill("A sentence.").join("\n\n")
  const started = performance.now()
  const { blocks } = parseArticle([{ index: 0, markdown }], "v1-fig")
  expect(performance.now() - started).toBeLessThan(1000)
  expect(blocks.length).toBe(40_000)
})
