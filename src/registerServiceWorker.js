// Registers the pass-through service worker (public/sw.js) so Chrome offers "Install app".
// Production only: in dev it would only get in the way of Vite's hot reload.
export function registerServiceWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  });
}
