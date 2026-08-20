// Minimal MV3 service worker. The content script handles all API calls
// and state directly — nothing needs to run in the background for now.
chrome.runtime.onInstalled.addListener(() => {
  console.log('Ticket Assignment extension installed.');
});
