// Toutes les références Sage d'un produit (réf. principale + déclinaisons), normalisées en majuscules.
export const collectProductRefs = (product) => [...new Set([
  product?.ref,
  product?.displayRef,
  ...(Array.isArray(product?.refs) ? product.refs : []),
  ...(Array.isArray(product?.variantRefs) ? product.variantRefs : String(product?.variantRefs || "").split(/\s+/)),
  ...((Array.isArray(product?.variations) ? product.variations : []).map((variation) => variation?.ref)),
].map((value) => String(value || "").trim().toUpperCase()).filter(Boolean))];
