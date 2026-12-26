import './lab-panel.css';

const copy = {
  en: {
    preview: 'Open Pet preview',
    handoff: 'The new tab takes over playback until you close it. Custom characters use the default character.',
    returnAudio: 'Close this tab to return playback to Studio.',
    sample: 'Test tone', clear: 'Clear WAV', proposed: 'Approve to check default character assets',
    title: 'Offline voice lab', collapse: 'Collapse', expand: 'Expand', close: 'Close',
    privacy: 'Offline protocol replay only. No live model, microphone or uploads.',
    format: 'PCM16 WAV · Mono or stereo · Up to 60 s and 24 MiB',
    choose: 'Choose WAV', rate: 'Playback rate', play: 'Play', cut: 'Stop playback', level: 'Lip sync level',
    empty: 'No file selected', reading: 'Reading…', ready: 'Ready', playing: 'Playing',
    stopped: 'Stopped', finished: 'Finished', interrupted: 'Playback interrupted', error: 'Playback failed',
    file: 'Unsupported WAV. Check format, size and duration.', read: 'Cannot read file. Choose it again.',
    audio: 'Audio unavailable. Check output and retry.', owner: 'Audio busy. Stop other playback and retry.',
    check: 'Check assets', accept: 'Accept asset check', cancel: 'Cancel check', idle: 'Default character assets',
    checking: 'Checking', done: 'Done', cancelled: 'Cancelled', failed: 'Check failed',
  },
  'zh-CN': {
    preview: '预览桌宠',
    handoff: '新标签页会接管试播，关闭后交还。非内置角色将使用默认角色。',
    returnAudio: '关闭此标签页，将试播交还给 Studio。',
    sample: '试播提示音', clear: '移除 WAV', proposed: '确认后检查默认角色资源',
    title: '离线语音实验室', collapse: '收起', expand: '展开', close: '关闭',
    privacy: '仅离线协议回放。不连接实时模型，不使用麦克风，不上传音频。',
    format: 'PCM16 WAV · 单声道或立体声 · 上限 60 秒、24 MiB',
    choose: '选择 WAV', rate: '播放采样率', play: '播放', cut: '停止播放', level: '口型音量',
    empty: '尚未选择文件', reading: '正在读取…', ready: '可以播放', playing: '正在播放',
    stopped: '已停止', finished: '播放完毕', interrupted: '播放中断', error: '播放失败',
    file: '不支持此 WAV，请检查格式、大小和时长。', read: '读取失败，请重新选择文件。',
    audio: '音频不可用，请检查输出设备后重试。', owner: '音频已被占用，请停止其他播放后重试。',
    check: '检查资源', accept: '接受资源检查', cancel: '取消检查', idle: '默认角色资源',
    checking: '正在检查', done: '检查完成', cancelled: '已取消', failed: '检查失败',
  },
  'zh-TW': {
    preview: '預覽桌寵',
    handoff: '新分頁會接管試播，關閉後交還。非內建角色將使用預設角色。',
    returnAudio: '關閉此分頁，將試播交還給 Studio。',
    sample: '試播提示音', clear: '移除 WAV', proposed: '確認後檢查預設角色資源',
    title: '離線語音實驗室', collapse: '收合', expand: '展開', close: '關閉',
    privacy: '僅離線協定回放。不連線至即時模型，不使用麥克風，不上傳音訊。',
    format: 'PCM16 WAV · 單聲道或立體聲 · 上限 60 秒、24 MiB',
    choose: '選擇 WAV', rate: '播放取樣率', play: '播放', cut: '停止播放', level: '嘴型音量',
    empty: '尚未選擇檔案', reading: '正在讀取…', ready: '可以播放', playing: '正在播放',
    stopped: '已停止', finished: '播放完畢', interrupted: '播放中斷', error: '播放失敗',
    file: '不支援此 WAV，請檢查格式、大小和長度。', read: '讀取失敗，請重新選擇檔案。',
    audio: '音訊無法使用，請檢查輸出裝置後重試。', owner: '音訊使用中，請停止其他播放後重試。',
    check: '檢查資源', accept: '接受資源檢查', cancel: '取消檢查', idle: '預設角色資源',
    checking: '正在檢查', done: '檢查完成', cancelled: '已取消', failed: '檢查失敗',
  },
  ja: {
    preview: 'ペットをプレビュー',
    handoff: '新しいタブを閉じるまで、そちらで試聴します。追加キャラには初期キャラを使います。',
    returnAudio: 'このタブを閉じると、Studio で再び試聴できます。',
    sample: 'テスト音', clear: 'WAV を解除', proposed: '承認後に初期キャラクターの素材を確認します',
    title: 'オフライン音声ラボ', collapse: '折りたたむ', expand: '展開する', close: '閉じる',
    privacy: 'オフラインでのプロトコル再生のみ。リアルタイムモデルへの接続、マイクの使用、アップロードはありません。',
    format: 'PCM16 WAV · モノラルまたはステレオ · 最大 60 秒、24 MiB',
    choose: 'WAV を選択', rate: '再生サンプルレート', play: '再生', cut: '再生停止', level: 'リップシンク音量',
    empty: 'ファイル未選択', reading: '読み込み中…', ready: '再生可能', playing: '再生中',
    stopped: '停止しました', finished: '再生完了', interrupted: '再生中断', error: '再生失敗',
    file: 'WAV の形式、サイズ、長さを確認してください。', read: '読み込み失敗。ファイルを選び直してください。',
    audio: '音声出力を確認して再試行してください。', owner: '音声が使用中です。他の再生を停止してください。',
    check: '素材を確認', accept: '素材の確認を承認', cancel: '確認を中止', idle: '初期キャラクターの素材',
    checking: '確認中', done: '確認完了', cancelled: '中止しました', failed: '確認失敗',
  },
  ko: {
    preview: '펫 미리보기',
    handoff: '새 탭을 닫을 때까지 그곳에서 재생합니다. 내장 캐릭터가 아니면 기본 캐릭터를 표시합니다.',
    returnAudio: '이 탭을 닫으면 Studio에서 다시 재생할 수 있습니다.',
    sample: '테스트 음', clear: 'WAV 제거', proposed: '승인 후 기본 캐릭터 리소스를 확인합니다',
    title: '오프라인 음성 실험실', collapse: '접기', expand: '펼치기', close: '닫기',
    privacy: '오프라인 프로토콜 재생 전용입니다. 실시간 모델 연결, 마이크 사용, 업로드는 없습니다.',
    format: 'PCM16 WAV · 모노 또는 스테레오 · 최대 60초, 24 MiB',
    choose: 'WAV 선택', rate: '재생 샘플링 속도', play: '재생', cut: '재생 중지', level: '입 모양 음량',
    empty: '선택한 파일 없음', reading: '읽는 중…', ready: '재생 준비 완료', playing: '재생 중',
    stopped: '재생 중지됨', finished: '재생 완료', interrupted: '재생 중단됨', error: '재생 실패',
    file: 'WAV 형식, 크기와 길이를 확인하세요.', read: '파일을 읽을 수 없습니다. 다시 선택하세요.',
    audio: '오디오 출력을 확인하고 다시 시도하세요.', owner: '오디오가 사용 중입니다. 다른 재생을 중지하세요.',
    check: '리소스 확인', accept: '리소스 확인 승인', cancel: '확인 취소', idle: '기본 캐릭터 리소스',
    checking: '확인 중', done: '확인 완료', cancelled: '취소됨', failed: '확인 실패',
  },
};

export function createLabPanel({ onFile, onPlay, onCut, onCheck, onCancel, onClose, getPetPreviewUrl }) {
  const panel = document.createElement('aside');
  panel.id = 'voice-lab';
  panel.setAttribute('aria-labelledby', 'voice-lab-title');
  panel.innerHTML = `
    <header>
      <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <path d="M2 8v2m3.5-6v10M9 2v14m3.5-11v8M16 7v4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
      </svg>
      <h2 id="voice-lab-title"></h2>
      <button type="button" aria-controls="voice-lab-body" aria-expanded="true">
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="m4 7 5 5 5-5" /></svg>
      </button>
      <button type="button" class="lab-close">
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="m4 4 10 10M4 14 14 4" /></svg>
      </button>
    </header>
    <div id="voice-lab-body">
      <p class="lab-privacy"></p>
      <p id="voice-lab-format"></p>
      <div class="lab-row lab-file">
        <input type="file" id="voice-lab-file" accept=".wav,audio/wav,audio/x-wav" hidden>
        <button type="button" class="lab-choose" aria-describedby="voice-lab-format"></button>
        <bdi></bdi>
        <button type="button" class="lab-clear" hidden></button>
      </div>
      <div class="lab-row">
        <select><option value="24000">GPT-Live · 24 kHz</option><option value="48000">MOSS · 48 kHz</option></select>
        <button type="button" class="lab-play"></button>
      </div>
      <div class="lab-row lab-readout">
        <p id="voice-lab-playback" role="status"></p>
        <label class="lab-level">RMS <meter min="0" max="1" value="0"></meter></label>
      </div>
      <div class="lab-row lab-assets">
        <button type="button" class="lab-check"></button>
        <span id="voice-lab-check" role="status"></span>
      </div>
      <div class="lab-row lab-pet">
        <span id="voice-lab-handoff"></span>
      </div>
    </div>`;
  const find = selector => panel.querySelector(selector);
  const body = find('#voice-lab-body');
  const fold = find('[aria-expanded]');
  const close = find('.lab-close');
  const file = find('input');
  const choose = find('.lab-choose');
  const clear = find('.lab-clear');
  const rate = find('select');
  const play = find('.lab-play');
  const check = find('.lab-check');
  const meter = find('meter');
  const filename = find('bdi');
  const playback = find('#voice-lab-playback');
  const readout = playback.parentElement;
  const assets = find('#voice-lab-check');
  const handoff = find('#voice-lab-handoff');
  const preview = getPetPreviewUrl ? document.createElement('a') : null;
  if (preview) {
    preview.target = '_blank';
    preview.rel = 'noopener noreferrer';
    preview.setAttribute('aria-describedby', handoff.id);
    // The character may change while the lab stays mounted.
    const refresh = () => { preview.href = getPetPreviewUrl(); };
    refresh();
    preview.onfocus = preview.onpointerdown = preview.onclick = preview.onauxclick = refresh;
    handoff.before(preview);
  } else {
    // Unmounting the panel alone cannot release the Pet tab's audio ownership.
    panel.classList.add('lab-pet-preview');
    close.remove();
    fold.setAttribute('aria-describedby', handoff.id);
  }
  const state = { phase: 'empty', task: 'idle', name: '', checked: 0, total: 0, bytes: 0 };
  let labels;

  function render() {
    const { phase, error, name, duration, task, checked, total, bytes } = state;
    const playing = phase === 'playing';
    const checking = task === 'checking';
    const retry = phase === 'error' && (error === 'owner' || error === 'audio');
    panel.classList.toggle('lab-playing', playing);
    // The controller retires an in-flight read when a file is replaced or cleared.
    file.disabled = choose.disabled = clear.disabled = playing;
    clear.hidden = !name;
    rate.disabled = playing;
    play.disabled = phase === 'reading' || (phase === 'error' && !retry);
    play.textContent = playing ? labels.cut : name ? labels.play : labels.sample;
    filename.textContent = filename.title = name || labels.empty;
    const status = phase === 'error' ? labels[error] || labels.error : labels[phase];
    const details = [status, duration > 0 && `${duration.toFixed(2)} s`, state.rate > 0 && `${state.rate / 1000} kHz`];
    const message = details.filter(Boolean).join(' · ');
    playback.hidden = phase === 'empty';
    playback.classList.toggle('lab-error', phase === 'error');
    if (playback.textContent !== message) playback.textContent = message;
    const pending = state.proposed && !checking;
    check.textContent = checking ? labels.cancel : pending ? labels.accept : labels.check;
    assets.classList.toggle('lab-error', !pending && task === 'failed');
    const count = total > 0 ? ` · ${checked}/${total}` : '';
    const size = task === 'done' ? ` · ${(bytes / 1048576).toFixed(2)} MiB` : '';
    const result = pending ? labels.proposed : labels[task] + count + size;
    if (assets.textContent !== result) assets.textContent = result;
  }

  function localize() {
    labels = copy[document.documentElement.lang] ?? copy.en;
    find('h2').textContent = labels.title;
    find('.lab-privacy').textContent = labels.privacy;
    find('#voice-lab-format').textContent = labels.format;
    handoff.textContent = preview ? labels.handoff : labels.returnAudio;
    if (preview) preview.textContent = labels.preview;
    choose.textContent = labels.choose;
    clear.textContent = labels.clear;
    file.setAttribute('aria-label', labels.choose);
    for (const [node, label] of [[rate, labels.rate], [meter, labels.level], [close, labels.close],
      [fold, body.hidden ? labels.expand : labels.collapse]]) {
      node.setAttribute('aria-label', label);
      node.title = label;
    }
    render();
  }

  panel.onkeydown = event => {
    // A held key must not activate the opposite action on the same button.
    if (event.repeat && event.key === 'Enter' && event.target.matches('button, a')) event.preventDefault();
    if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) event.stopPropagation();
  };
  fold.onclick = () => {
    body.hidden = !body.hidden;
    // Keep the same live status accessible while hiding all playback controls.
    playback.classList.toggle('sr-only', body.hidden);
    if (body.hidden) panel.append(playback);
    else readout.prepend(playback);
    fold.setAttribute('aria-expanded', String(!body.hidden));
    localize();
  };
  close.onclick = () => { onClose(); destroy(); };
  choose.onclick = () => file.click();
  clear.onclick = () => {
    onFile(null);
    play.focus();
  };
  file.onchange = () => {
    const selected = file.files[0];
    file.value = '';
    if (selected) onFile(selected);
  };
  play.onclick = () => state.phase === 'playing' ? onCut() : onPlay(Number(rate.value));
  check.onclick = () => state.task === 'checking' ? onCancel() : onCheck();
  const language = new MutationObserver(localize);
  language.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  localize();
  document.body.append(panel);

  function update(patch) {
    if ('level' in patch) meter.value = patch.level;
    if ('phase' in patch && patch.phase !== 'playing') meter.value = 0;
    if (Object.keys(patch).some(key => key !== 'level' && state[key] !== patch[key])) {
      Object.assign(state, patch);
      render();
    }
  }
  function destroy() {
    language.disconnect();
    panel.remove();
  }
  return { update, destroy };
}
