/**
 * Set a key named `__proto__` on the object that `getProperties()` or `toObject()` returns.
 *
 * A plain assignment to `__proto__` goes through the setter inherited from `Object.prototype`,
 * which ignores a string: the key would be silently dropped. Defining it creates a regular own
 * property instead, as `JSON.parse` does on current engines.
 *
 * Node.js 0.10 and earlier cannot return such a key: whatever is defined under that name,
 * reading it gives the prototype of the object. Returning an object without the key, or with a
 * prototype in place of its value, would hide that, so this throws there instead.
 *
 * @param object - The object to set the key on.
 * @param value - What the file gives for that key.
 *
 * @throws If the engine does not give the value back when the key is read.
 */
export const setPrototypeAccessorKey = (object: Record<string, string>, value: string): void => {
  const key = '__proto__'
  Object.defineProperty(object, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  })
  if (object[key] !== value) {
    throw new Error(
      "a key named '__proto__' cannot be returned on this JavaScript engine: use a newer one (Node.js 0.12 or later), or rename the key"
    )
  }
}
