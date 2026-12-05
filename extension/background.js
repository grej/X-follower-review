import { listOwner, openReview } from './navigation.mjs';

// Only extension pages need private preferences and manual account decisions.
chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });

chrome.runtime.onMessage.addListener((message, sender) => {
  if (
    message?.type !== 'open-review' ||
    sender.frameId !== 0 ||
    sender.id !== chrome.runtime.id ||
    !sender.tab
  )
    return;
  const owner = listOwner(sender.url);
  if (owner && owner === message.owner) openReview(owner, sender.tab.id);
});
