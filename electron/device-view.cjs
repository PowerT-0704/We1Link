'use strict';

const SELF_SERVICE_URL = 'http://10.26.30.254:8080/selfservice/';

async function openOnlineDevices(service, id, openExternal) {
  const scope = service.network?.current;
  const current = () => scope && service.network.current?.signal === scope.signal && service.currentPortalOverview()?.id === id;
  if (!Number.isSafeInteger(id) || !current()) throw new Error('校园网会话已变化，请刷新状态后再查看在线设备。');
  await service.network.sourceRoute(scope, SELF_SERVICE_URL);
  if (!current()) throw new Error('校园网会话已变化，请刷新状态后再查看在线设备。');
  await openExternal(SELF_SERVICE_URL);
}

module.exports = { openOnlineDevices };
