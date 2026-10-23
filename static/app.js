const $ = id => document.getElementById(id);
let sample = 'camera', upload = null, original = '/samples/camera', result = null, showOriginal = false, objectUrl = null;
let busy = false;

function thresholdState() {
  const threshold = Number($('threshold').value);
  const valid = $('threshold').value.trim() !== '' && Number.isFinite(threshold) && threshold >= 0 && threshold <= 100;
  const state = !valid || result?.status !== 'estimated' ? 'unknown' : Number(result.level_m.toFixed(2)) > threshold ? 'exceeded' : 'below';
  const element = $('threshold-state');
  element.className = `threshold-state ${state}`;
  element.textContent = !valid ? '请输入 0～100 米之间的阈值' : state === 'exceeded' ? `候选读数超过 ${threshold.toFixed(2)} 米 · 演示预警` : state === 'below' ? `候选读数未超过 ${threshold.toFixed(2)} 米` : '无法判断是否超限';
  return valid;
}

function reset() {
  result = null; showOriginal = false;
  $('preview').src = original;
  $('status').textContent = '等待识别'; $('status').className = '';
  $('level').textContent = '—'; $('reason').textContent = '选择图片后，点击开始识别。';
  $('anchor-count').textContent = '—'; $('elapsed').textContent = '—'; $('anchor-list').textContent = '';
  $('view-toggle').disabled = true; $('view-toggle').textContent = '查看原图'; $('download').disabled = true;
  thresholdState();
}

document.querySelectorAll('[data-sample]').forEach(button => button.addEventListener('click', () => {
  if (busy) return;
  if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = null; }
  sample = button.dataset.sample; upload = null; $('upload').value = '';
  original = `/samples/${sample}`;
  $('image-title').textContent = sample === 'camera' ? '摄像头图1.jpg' : '非摄像头图1.jpg';
  document.querySelectorAll('[data-sample]').forEach(b => b.classList.toggle('selected', b === button));
  reset();
}));

$('upload').addEventListener('change', () => {
  const file = $('upload').files[0];
  if (!file) return;
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 20 * 1024 * 1024) {
    $('reason').textContent = '请上传不超过 20 MB 的 JPG、PNG 或 WebP 图片。';
    $('upload').value = ''; return;
  }
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  upload = file; sample = null; objectUrl = URL.createObjectURL(file); original = objectUrl;
  $('image-title').textContent = file.name;
  document.querySelectorAll('[data-sample]').forEach(b => b.classList.remove('selected'));
  reset();
});

$('threshold').addEventListener('input', thresholdState);
$('analyze').addEventListener('click', async () => {
  if (busy || !thresholdState()) return;
  busy = true;
  $('loading').hidden = false; $('analyze').disabled = true; $('upload').disabled = true;
  $('view-toggle').disabled = true; $('download').disabled = true;
  document.querySelectorAll('[data-sample]').forEach(b => b.disabled = true);
  $('status').textContent = '识别中'; $('level').textContent = '—';
  $('anchor-count').textContent = '—'; $('elapsed').textContent = '—'; $('anchor-list').textContent = '';
  result = null; thresholdState();
  $('reason').textContent = '正在自动寻找水尺、刻度和水线…';
  try {
    const body = new FormData(); body.append('threshold', $('threshold').value);
    if (upload) body.append('file', upload);
    const response = await fetch(upload ? '/api/analyze' : `/api/analyze-sample/${sample}`, {method:'POST', body});
    const payload = await response.json();
    if (!response.ok) throw new Error(typeof payload.detail === 'string' ? payload.detail : '图片处理失败，请检查图片或阈值。');
    result = payload; showOriginal = false;
    $('preview').src = result.annotated_image;
    $('view-toggle').disabled = false; $('view-toggle').textContent = '查看原图'; $('download').disabled = false;
    $('status').textContent = result.status === 'estimated' ? '参考估计' : '无法可靠读数'; $('status').className = result.status;
    $('level').textContent = result.level_m === null ? '—' : result.level_m.toFixed(2);
    $('reason').textContent = result.reason;
    $('anchor-count').textContent = `${result.anchors.length} 个`; $('elapsed').textContent = `${result.elapsed_s.toFixed(2)} 秒`;
    $('anchor-list').textContent = result.anchors.length ? '识别刻度：' + result.anchors.map(a => a.text).join(' / ') : '';
    thresholdState();
  } catch (error) {
    result = null; $('status').textContent = '处理失败'; $('status').className = 'unreadable';
    $('preview').src = original; $('level').textContent = '—'; $('reason').textContent = error.message; thresholdState();
  } finally {
    busy = false; $('loading').hidden = true; $('analyze').disabled = false; $('upload').disabled = false;
    document.querySelectorAll('[data-sample]').forEach(b => b.disabled = false);
  }
});

$('view-toggle').addEventListener('click', () => {
  if (!result) return;
  showOriginal = !showOriginal;
  $('preview').src = showOriginal ? original : result.annotated_image;
  $('view-toggle').textContent = showOriginal ? '查看标注' : '查看原图';
});

$('download').addEventListener('click', () => {
  if (!result) return;
  const {annotated_image, ...data} = result;
  data.threshold_m = Number($('threshold').value);
  data.threshold_state = !Number.isFinite(data.threshold_m) || data.threshold_m < 0 || data.threshold_m > 100 || $('threshold').value.trim() === '' ? 'unknown' : result.status !== 'estimated' ? 'unknown' : Number(result.level_m.toFixed(2)) > data.threshold_m ? 'exceeded' : 'below';
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], {type:'application/json'}));
  const link = document.createElement('a'); link.href = url; link.download = 'water-level-result.json'; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
