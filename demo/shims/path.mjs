export const resolve = (...parts) => parts.filter(Boolean).join('/');
export const join = resolve;
export const dirname = (path) => path.split('/').slice(0, -1).join('/');
export default { resolve, join, dirname };
