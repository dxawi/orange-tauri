'use strict';
/* JS 爬虫 worker：蜘蛛代码在这里跑，同步 req 只阻塞这个线程。 */
const { parentPort, workerData } = require('worker_threads');
const { JsSpiderCore } = require('./js-spider');

const jsLocal = { ...(workerData.jsLocal || {}) };
const store = {
  get: (k) => jsLocal[k],
  set: (k, v) => {
    jsLocal[k] = v;
    parentPort.postMessage({ type: 'local-set', key: k, value: v });
  },
  delete: (k) => {
    delete jsLocal[k];
    parentPort.postMessage({ type: 'local-delete', key: k });
  },
};

const spider = new JsSpiderCore(workerData.site, store, workerData.proxyBase);

parentPort.on('message', async (msg) => {
  try {
    let result;
    if (msg.type === 'call') result = await spider.call(msg.name, msg.args, msg.allowMissing);
    else if (msg.type === 'proxy') result = await spider.proxy(msg.params);
    else if (msg.type === 'warmup') { await spider.ensureInit(); result = 'ok'; }
    else throw new Error(`未知消息 ${msg.type}`);
    parentPort.postMessage({ id: msg.id, ok: true, result });
  } catch (e) {
    parentPort.postMessage({ id: msg.id, ok: false, error: String((e && e.message) || e) });
  }
});
