// Demo pages have no file system. The catalog is inlined at build time.
export const existsSync = () => true;
export const readFileSync = () => { throw new Error('No file system in the demo page.'); };
export default {};
