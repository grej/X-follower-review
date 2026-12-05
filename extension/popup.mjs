import { listOwner, openReview } from './navigation.mjs';
const tab = (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
const owner = listOwner(tab?.url);
const status = document.querySelector('#status');
const scan = document.querySelector('#scan');
const review = document.querySelector('#review');
status.textContent = owner
  ? 'Following list for @' + owner
  : 'Open an X Following page to scan, or review an exported file.';
scan.disabled = !owner;
review.disabled = false;
const attach = () =>
  chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['capture.js'] });
scan.onclick = async () => {
  try {
    await attach();
    window.close();
  } catch (err) {
    status.textContent = err.message;
  }
};
review.onclick = async () => {
  try {
    if (owner) await attach();
    await openReview(owner, owner ? tab.id : undefined);
    window.close();
  } catch (err) {
    status.textContent = err.message;
  }
};
