// The whole program travels in the link itself, so nothing is uploaded.
const pump = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
const MAX = 20000;

export async function pack(state) {
  const bytes = await pump(new TextEncoder().encode(JSON.stringify(state)), new CompressionStream('deflate-raw'));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

/** Returns null for anything that is not a program link. */
export async function unpack(text) {
  if (!text || text.length > MAX) return null;
  try {
    const bytes = Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
    const state = JSON.parse(new TextDecoder().decode(await pump(bytes, new DecompressionStream('deflate-raw'))));
    if (typeof state?.source !== 'string' || state.source.length > MAX) return null;
    return { source: state.source, opt: state.opt === 1 ? 1 : 0, at: Number.isInteger(state.at) && state.at >= 0 ? state.at : 0 };
  } catch { return null; }
}
