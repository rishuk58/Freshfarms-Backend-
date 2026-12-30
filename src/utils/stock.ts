import { parseJson } from './helpers'

// Returns updated variants JSON when the product has variants and variantLabel
// matches one; otherwise null. delta may be negative (order) or positive (restock).
export function bumpVariantStock(variantsJson: any, variantLabel: string, delta: number): string | null {
  const vs = parseJson(variantsJson, [])
  if (!Array.isArray(vs) || !vs.length || !variantLabel) return null
  let found = false
  const next = vs.map((v: any) => {
    if (v.label !== variantLabel) return v
    found = true
    return { ...v, stock: Math.max(0, Number(v.stock ?? 0) + delta) }
  })
  return found ? JSON.stringify(next) : null
}
