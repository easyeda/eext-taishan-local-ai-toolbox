// The SSH worker is short-lived. Compute throughput in the persistent EDA window
// from board monotonic timestamps, independent of UI polling and SSH latency.
const dashboardHistory = new Map();
let lastNetwork = null;

function resetDashboard() {
  lastNetwork = null;
  dashboardHistory.clear();
}

for (const button of all('nav button')) button.insertAdjacentHTML('afterbegin', icon(button.dataset.tab));
for (const id of ['rx', 'tx']) $('#'+id+' b').insertAdjacentHTML('afterbegin', icon(id));
$('.netTitle h3').insertAdjacentHTML('afterbegin', icon('network'));

function networkRates(sample, previous) {
  const rates = {rx:null, tx:null};
  if (!sample?.name || sample.name !== previous?.name || sample.up === false || previous.up === false) return rates;
  if (!Number.isFinite(sample.time) || !Number.isFinite(previous.time)) return rates;
  const elapsed = sample.time - previous.time;
  if (elapsed <= 0) return rates;
  for (const key of ['rx', 'tx']) {
    if (!Number.isSafeInteger(sample[key]) || !Number.isSafeInteger(previous[key])) continue;
    const bytes = sample[key] - previous[key];
    if (previous[key] >= 0 && bytes >= 0) rates[key] = bytes / elapsed;
  }
  return rates;
}

function formatBytes(value, perSecond = false) {
  if (!Number.isFinite(value) || value < 0) return '—';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let index = 0;
  while (value >= 1024 && index < units.length-1) { value /= 1024; index++; }
  return value.toFixed(index && value < 100 ? 1 : 0)+' '+units[index]+(perSecond ? '/s' : '');
}

function chart(key, value, variable = false) {
  if (!Number.isFinite(value)) {
    dashboardHistory.delete(key);
    return '';
  }
  const points = dashboardHistory.get(key) || [];
  points.push(value);
  if (points.length > 40) points.shift();
  dashboardHistory.set(key, points);
  const peak = variable ? Math.max(1, ...points) * 1.1 : 100;
  const coords = points.map((v,i) => [
    points.length === 1 ? 198 : 2 + i * 196 / (points.length-1),
    32 - 29 * Math.min(1, Math.max(0, v / peak))
  ]);
  const path = coords.map(([x,y]) => x.toFixed(1)+','+y.toFixed(1)).join(' ');
  const [x,y] = coords.at(-1);
  const graph = points.length < 2 ? '' :
    '<polygon points="2,37 '+path+' 198,37" fill="url(#trend-'+key+')"/>'+
    '<polyline points="'+path+'" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" vector-effect="non-scaling-stroke" fill="none"/>';
  return '<svg viewBox="0 0 200 37" preserveAspectRatio="none" aria-hidden="true">'+
    '<defs><linearGradient id="trend-'+key+'" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".18"/><stop offset="1" stop-color="currentColor" stop-opacity=".015"/></linearGradient></defs>'+
    graph+'<circle cx="'+x+'" cy="'+y+'" r="2" fill="currentColor"/></svg>';
}

function dashboardMetric(key, label, value, note) {
  const tile = document.createElement('article');
  tile.className = 'metric';
  tile.id = 'metric-'+key;
  tile.innerHTML = '<b>'+icon(key)+'</b><strong></strong><p></p><div class="spark"></div>';
  tile.querySelector('b').append(label);
  const reading = tile.querySelector('strong');
  if (Number.isFinite(value)) {
    reading.textContent = Number(value.toFixed(1));
    const unit = document.createElement('small');
    unit.textContent = '%';
    reading.append(unit);
  } else reading.textContent = '—';
  tile.querySelector('p').textContent = note;
  tile.querySelector('.spark').innerHTML = chart(key,value);
  return tile;
}

function loadBars(values, title) {
  return values.map((v, i) => {
    const valid = Number.isFinite(v);
    const percent = valid ? Math.round(Math.max(0, Math.min(100, v))) : 0;
    return '<div class="bars">'+title+' '+i+'<div class="track"><div style="width:'+percent+'%"></div></div><span>'+
      (valid ? percent+'%' : '—')+'</span></div>';
  }).join('');
}

function renderNetwork(net) {
  const rates = networkRates(net, lastNetwork);
  lastNetwork = net ? {...net} : null;
  const state = $('#netState');
  state.className = net?.up === true ? 'online' : '';
  state.textContent = !net ? '暂无数据' : net.up === true ? '已连接' : net.up === false ? '未连接' : '未知';
  $('#netName').textContent = net?.name || (net ? '未找到网卡' : '请更新连接端');
  const speed = net?.speed;
  $('#netSpeed').textContent = speed > 0 ? (speed >= 1000 ? speed/1000+' Gbps' : speed+' Mbps') : '';
  $('#netAddress').textContent = net?.ip ? 'IPv4  '+net.ip : '';
  for (const key of ['rx','tx']) {
    const part = $('#'+key);
    part.querySelector('strong').textContent = formatBytes(rates[key], true);
    part.querySelector('small').textContent = '累计 '+formatBytes(net?.[key]);
    part.querySelector('.spark').innerHTML = chart(key, rates[key], true);
  }
}

function renderDashboard(m, soc) {
  const freq = hz => Number.isFinite(hz) && hz > 0 ? Math.round(hz/1e6)+' MHz' : '';
  const temp = c => Number.isFinite(c) ? c+' °C' : '';
  const details = (...items) => items.filter(Boolean).join(' · ');
  const usage = ([free,total]) => total > 0 && Number.isFinite(free) ? Math.round(100*(total-free)/total) : null;
  const [free,total] = m.memory;
  const gpu = m.gpu;
  const npu = m.npu ?? [];
  const valid = npu.filter(Number.isFinite);
  const avg = valid.length ? Math.round(valid.reduce((a,b)=>a+b,0)/valid.length) : null;
  $('#cards').replaceChildren(
    dashboardMetric('cpu','处理器',m.cpu[0],details((m.cpu.length-1)+' 核',temp(m.temp))),
    dashboardMetric('ram','内存',usage(m.memory),gib(total-free)+' / '+gib(total)+' GiB'),
    dashboardMetric('disk','磁盘',usage(m.disk),'可用 '+gib(m.disk[0])+' / '+gib(m.disk[1])+' GiB'),
    dashboardMetric('gpu','GPU',gpu?.load,details(freq(gpu?.freq),temp(gpu?.temp)) || (!gpu ? '请更新连接端' : '图形处理器')),
    dashboardMetric('npu','NPU',avg,details(avg == null ? '负载不可读' : npu.length>1 ? npu.length+' 核平均' : '当前负载',freq(m.freq)))
  );
  renderNetwork(m.network);
  $('#cores').innerHTML = loadBars(m.cpu.slice(1),'CPU');
  $('#npu').innerHTML = npu.length ? loadBars(npu,npu.length>1?'NPU':'总负载') : '<p>未读到负载，请检查 RKNPU 驱动与 debugfs 读取权限。</p>';
  const info = {
    '设备名称':m.host,'板型':m.model,'处理器':soc+' · '+m.arch,'Linux 内核':m.kernel,'Python':m.python,
    '运行时长':Math.floor(m.uptime/3600)+' 小时 '+Math.floor(m.uptime/60)%60+' 分钟',
    'NPU 驱动':m.driver||'版本不可读','已部署模型':Object.values(models).filter(x=>x.ready).length+' 个'
  };
  const list = $('#info');
  list.replaceChildren();
  for (const [name,value] of Object.entries(info)) {
    const row = document.createElement('div');
    row.className = 'row';
    row.textContent = name;
    const detail = document.createElement('b');
    detail.textContent = value||'未知';
    row.append(detail);
    list.append(row);
  }
}
