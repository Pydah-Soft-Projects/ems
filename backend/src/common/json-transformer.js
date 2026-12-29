'use strict';

function cloneDefault(defaultValue) {
  if (Array.isArray(defaultValue)) return [];
  if (defaultValue && typeof defaultValue === 'object') return { ...defaultValue };
  return defaultValue;
}

/**
 * Safe JSON transformer for TypeORM text columns (replacing TypeORM's `simple-json`,
 * which throws `SyntaxError: Unexpected end of JSON input` on empty strings).
 */
function createJsonTransformer(defaultValue = null) {
  return {
    to: (value) => {
      if (value === undefined || value === null) {
        return defaultValue === null ? null : JSON.stringify(defaultValue);
      }
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) {
          return defaultValue === null ? null : JSON.stringify(defaultValue);
        }
        try {
          JSON.parse(trimmed);
          return trimmed;
        } catch {
          return defaultValue === null ? null : JSON.stringify(defaultValue);
        }
      }
      return JSON.stringify(value);
    },
    from: (value) => {
      if (value === undefined || value === null) {
        return cloneDefault(defaultValue);
      }
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) {
          return cloneDefault(defaultValue);
        }
        try {
          return JSON.parse(trimmed);
        } catch {
          return cloneDefault(defaultValue);
        }
      }
      return value;
    },
  };
}

const jsonArrayTransformer = createJsonTransformer([]);
const nullableJsonTransformer = createJsonTransformer(null);

module.exports = {
  createJsonTransformer,
  jsonArrayTransformer,
  nullableJsonTransformer,
};
