import { isDeepStrictEqual } from 'node:util'

export const string = (options = {}) => ({ type: 'string', ...options })
export const integer = (options = {}) => ({ type: 'integer', ...options })
export const array = (items, options = {}) => ({ type: 'array', items, ...options })
export const object = (properties, required = []) => ({
  type: 'object', properties, required, additionalProperties: false,
})

export function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// The registry uses a small subset of JSON Schema. Projecting output removes
// unrecognized response fields before the result reaches stdout or an agent.
export function validate(schema, value, project = false) {
  if (schema.enum && !schema.enum.includes(value)) return undefined
  if (schema.oneOf) {
    const matches = schema.oneOf.map((branch) => validate(branch, value, project))
      .filter((item) => item !== undefined)
    return matches.length === 1 ? matches[0] : undefined
  }
  if (Array.isArray(schema.type)) {
    for (const type of schema.type) {
      const checked = validate({ ...schema, type }, value, project)
      if (checked !== undefined) return checked
    }
    return undefined
  }
  switch (schema.type) {
    case 'object': {
      if (!isObject(value) || schema.required.some((key) => !Object.hasOwn(value, key))) return undefined
      const result = {}
      for (const [key, field] of Object.entries(value)) {
        if (!Object.hasOwn(schema.properties, key)) {
          if (project) continue
          return undefined
        }
        const checked = validate(schema.properties[key], field, project)
        if (checked === undefined) return undefined
        result[key] = checked
      }
      return result
    }
    case 'array': {
      if (!Array.isArray(value) || value.length < (schema.minItems ?? 0) ||
          value.length > (schema.maxItems ?? Infinity)) return undefined
      const items = value.map((item) => validate(schema.items, item, project))
      if (items.includes(undefined)) return undefined
      if (schema.uniqueItems && items.some((item, index) =>
        items.slice(0, index).some((previous) => isDeepStrictEqual(previous, item)))) return undefined
      return items
    }
    case 'string':
      if (typeof value !== 'string' || value.length < (schema.minLength ?? 0) ||
          value.length > (schema.maxLength ?? Infinity)) return undefined
      if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) return undefined
      return value
    case 'integer':
      if (!Number.isSafeInteger(value)) return undefined
      // falls through
    case 'number':
      if (!Number.isFinite(value) || value < (schema.minimum ?? -Infinity) ||
          value > (schema.maximum ?? Infinity)) return undefined
      return value
    case 'boolean':
      return typeof value === 'boolean' ? value : undefined
    case 'null':
      return value === null ? value : undefined
    default:
      return undefined
  }
}
