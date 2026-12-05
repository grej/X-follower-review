export function listOwner(address) {
  try {
    const url = new URL(address);
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      !/^(www\.)?(x|twitter)\.com$/.test(url.hostname)
    )
      return '';
    return url.pathname.match(/^\/(\w{1,15})\/following\/?$/i)?.[1].toLowerCase() || '';
  } catch {
    return '';
  }
}
export function openReview(owner = '', tabId) {
  const url = new URL(chrome.runtime.getURL('review.html'));
  if (owner) url.searchParams.set('owner', owner);
  if (Number.isInteger(tabId)) url.searchParams.set('tab', tabId);
  return chrome.tabs.create({ url: url.href });
}
