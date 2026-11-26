const status = document.querySelector('[data-offline-status]');
function show(message) {
  if (status) status.textContent = message;
}

async function check(worker) {
  if (!worker) return;
  const channel = new MessageChannel();
  channel.port1.onmessage = ({data}) => {
    show(data.ready ? 'オフライン利用可能' : 'オフライン準備未完了');
    channel.port1.close();
  };
  worker.postMessage({type: 'pe-check'}, [channel.port2]);
}

async function register() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) {
    show('オフライン保存はこの環境で利用できません');
    return;
  }
  show('オフライン準備中');
  navigator.serviceWorker.addEventListener('message', ({data}) => {
    if (navigator.serviceWorker.controller) return;
    if (data?.type === 'pe-install') show('オフライン準備中 ' + data.completed + '/' + data.total);
    if (data?.type === 'pe-install-failed') {
      show('オフライン保存失敗・再読み込みで再試行');
      if (status) status.title = data.file || '';
    }
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => check(navigator.serviceWorker.controller));
  try {
    const registration = await navigator.serviceWorker.register('./sw.js', {updateViaCache: 'none'});
    function watch() {
      const worker = registration.installing;
      worker?.addEventListener('statechange', () => {
        if (worker.state === 'redundant' && !registration.active) show('オフライン保存失敗・再読み込みで再試行');
      });
    }
    registration.addEventListener('updatefound', watch);
    watch();
    const active = await navigator.serviceWorker.ready;
    await check(navigator.serviceWorker.controller || active.active);
  } catch {
    show('オフライン保存を利用できません');
  }
}
register();
