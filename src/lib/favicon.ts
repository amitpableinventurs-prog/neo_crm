export const DEFAULT_FAVICON = '/favicon-32.png';

/** Shows a company's own favicon, or the Neonage icon when it has none. */
export function applyDocumentFavicon(href: string): void {
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    document.head.appendChild(link);
  }
  // Company icons can be any image type or size, so let the browser detect them.
  link.removeAttribute('type');
  link.removeAttribute('sizes');
  link.href = href || DEFAULT_FAVICON;
}
