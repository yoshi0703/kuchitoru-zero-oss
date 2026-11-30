import { isGbpSourceUrl } from '../../../../../supabase/functions/_shared/google-review-link'
import type { CanonicalNap, JsonLdSnapshot } from './types'

const ALLOWED_TYPES = new Set(['LocalBusiness', 'Restaurant', 'CafeOrCoffeeShop', 'Store', 'MedicalBusiness', 'ProfessionalService', 'HealthAndBeautyBusiness'])

export interface LocalBusinessInput {
  nap: CanonicalNap
  schemaType?: string
  description?: string
  imageUrl?: string
  priceRange?: string
  address?: {
    streetAddress?: string
    addressLocality?: string
    addressRegion?: string
    postalCode?: string
  }
  sameAs?: readonly string[]
}

function localJsonLdUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (url.protocol === 'https:' || url.protocol === 'http:')
      && !url.username && !url.password && !isGbpSourceUrl(value)
  } catch {
    return false
  }
}

export function buildLocalBusinessJsonLd(input: LocalBusinessInput, generatedAt: string): JsonLdSnapshot {
  const schemaType = input.schemaType && ALLOWED_TYPES.has(input.schemaType) ? input.schemaType : 'LocalBusiness'
  const jsonLd: Record<string, unknown> = { '@context': 'https://schema.org', '@type': schemaType }
  if (input.nap.name.valid) jsonLd.name = input.nap.name.original.trim()
  const postalAddress = Object.fromEntries(Object.entries({
    streetAddress: input.address?.streetAddress?.trim() || (input.nap.address.valid ? input.nap.address.original.trim() : ''),
    addressLocality: input.address?.addressLocality?.trim(),
    addressRegion: input.address?.addressRegion?.trim(),
    postalCode: input.address?.postalCode?.trim(),
  }).filter(([, value]) => Boolean(value)))
  if (Object.keys(postalAddress).length) jsonLd.address = { '@type': 'PostalAddress', ...postalAddress }
  if (input.nap.phone.valid) jsonLd.telephone = input.nap.phone.canonical
  if (input.nap.url.valid && localJsonLdUrl(input.nap.url.canonical)) jsonLd.url = input.nap.url.canonical
  if (input.description?.trim()) jsonLd.description = input.description.trim()
  const image = input.imageUrl?.trim()
  if (image && localJsonLdUrl(image)) jsonLd.image = image
  if (input.priceRange?.trim()) jsonLd.priceRange = input.priceRange.trim()
  const sameAs = input.sameAs?.map((url) => url.trim()).filter(localJsonLdUrl)
  if (sameAs?.length) jsonLd.sameAs = sameAs
  return { version: 1, generatedAt, schemaType, jsonLd, serialized: serializeJsonLd(jsonLd) }
}

export function serializeJsonLd(value: Readonly<Record<string, unknown>>): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
}
