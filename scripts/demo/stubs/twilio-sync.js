// Offline stand-in for the Twilio Sync JS SDK, swapped in for the CDN script
// by scripts/demo/run.sh. Reads map items from the demo server and gets live
// updates over Server-Sent Events (see scripts/demo/stubs/demo.ts). Covers
// only what the booth pages use: Client#map, SyncMap#get and the
// itemUpdated event.
(function () {
  function SyncMap(name) {
    this.name = name;
    this.base = '/demo/sync/maps/' + encodeURIComponent(name);
  }

  SyncMap.prototype.get = async function (key) {
    const res = await fetch(this.base + '/items/' + encodeURIComponent(key));
    if (!res.ok) throw Object.assign(new Error('Sync map item not found'), { status: res.status });
    return { key: key, data: await res.json() };
  };

  SyncMap.prototype.on = function (event, handler) {
    if (event !== 'itemUpdated') return;
    const source = new EventSource(this.base + '/events');
    source.addEventListener('message', function (e) {
      const { key, data } = JSON.parse(e.data);
      handler({ item: { key: key, data: data } });
    });
  };

  function Client() {}
  Client.prototype.map = async function (name) {
    return new SyncMap(name);
  };

  window.Twilio = window.Twilio || {};
  window.Twilio.Sync = { Client: Client };
})();
