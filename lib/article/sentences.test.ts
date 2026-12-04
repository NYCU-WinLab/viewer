import { describe, expect, test } from "bun:test"

import { sentencesOf } from "./sentences"

const cut = (text: string) => {
  const out = sentencesOf(text)
  expect(out.join("")).toBe(text)
  return out.map((s) => s.trim())
}

describe("sentencesOf", () => {
  test("cuts at a stop before a capital", () => {
    expect(cut("One thing. Two things! Three?")).toEqual([
      "One thing.",
      "Two things!",
      "Three?",
    ])
  })

  test("keeps abbreviations, initials and figure references", () => {
    expect(
      cut(
        "As in Fig. 2 and Eq. 3, see Vaswani et al. Their model, e.g. Transformer, works. J. Smith agrees."
      )
    ).toEqual([
      "As in Fig. 2 and Eq. 3, see Vaswani et al. Their model, e.g. Transformer, works.",
      "J. Smith agrees.",
    ])
  })

  test("never cuts inside math, bold or brackets", () => {
    expect(
      cut(
        "It maps $( x _ { 1 } , . . . , x _ { n } )$ to $\\mathbf { z }$ . Given z, it decodes. **A. B** holds (see Sec. A. More). Done."
      )
    ).toEqual([
      "It maps $( x _ { 1 } , . . . , x _ { n } )$ to $\\mathbf { z }$ .",
      "Given z, it decodes.",
      "**A. B** holds (see Sec. A. More).",
      "Done.",
    ])
  })

  test("leaves a decimal and a lower case start alone", () => {
    expect(cut("It reaches 28.4 BLEU. then more.")).toEqual([
      "It reaches 28.4 BLEU. then more.",
    ])
  })

  test("closes a quote with its sentence", () => {
    expect(cut('He said "stop." Then left.')).toEqual([
      'He said "stop."',
      "Then left.",
    ])
  })
})
