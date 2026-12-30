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

const liveCopy = {
  en: {
    title: 'Voice lab', section: 'Full-Duplex Live & Co-Gaze', offline: 'Offline Replay', sim: 'MOSS Sim (0 Credits)',
    demo: 'Switch to Demo', startSession: 'Start Session', stopSession: 'Stop Session',
    triggerSilentGesture: 'Silent Nod (Mid-Speech)', triggerBargeIn: 'Barge-In (Keep Task)', reviseTask: 'Revise Task A→B',
    approve: 'Approve rig check', cancel: 'Cancel task', invalidateCoGaze: 'Invalidate View (Scroll)',
    targets: ['Left Code', 'Center Card', 'Right Console'],
    simInfo: 'Local counting demo with a background rig check. No microphone or credits.',
    liveInfo: 'Paid session. Microphone audio goes to MOSS through the local proxy.',
    keyReady: 'Live key set', keyMissing: 'Live key missing', limit: 'Live up to {s}s',
    outputFree: 'Output free', outputBusy: 'Output busy', outputHere: 'Output reserved here', unknown: 'Voice status unavailable',
    MODE_SWITCH_REQUIRES_STOP: 'Stop this session before switching modes.',
    AUDIO_GESTURE_REQUIRED: 'Click Start Session again to enable audio.',
    MISSING_API_KEY: 'Set the MOSS API key on the server to use Live.',
    VOICE_SESSION_OCCUPIED: 'End the other voice session first.',
    AUDIO_OUTPUT_BUSY: 'Stop other audio playback first.', LEASE_LOST: 'Audio control lost. Session stopped.',
    fields: ['Status', 'Generation', 'Chunks acknowledged', 'Partial chunk (ms)', 'Evidence', 'Heard', 'Active tasks', 'Usage'],
    idle: 'Idle', connecting: 'Connecting', ready: 'Ready', speaking: 'Speaking', interrupted: 'Interrupted',
    closing: 'Closing', closed: 'Closed', error: 'Session failed', failed: 'Action failed',
  },
  'zh-CN': {
    title: '语音实验室', section: '全双工实时对话与共同注视', offline: '离线回放', sim: 'MOSS 模拟（零费用）',
    demo: '切换演示角色', startSession: '开始会话', stopSession: '结束会话',
    triggerSilentGesture: '说话时静默点头', triggerBargeIn: '打断并保留任务', reviseTask: '修订任务 A→B',
    approve: '批准检查角色模型', cancel: '取消任务', invalidateCoGaze: '模拟滚动使视图失效',
    targets: ['左侧代码', '中间卡片', '右侧控制台'],
    simInfo: '本地模拟数数，同时检查角色模型。无需麦克风，不扣费。',
    liveInfo: '付费会话。麦克风音频将通过本地代理发送至 MOSS。',
    keyReady: '实时密钥已配置', keyMissing: '实时密钥未配置', limit: '实时上限 {s} 秒',
    outputFree: '输出空闲', outputBusy: '输出占用中', outputHere: '本会话占用输出', unknown: '暂时无法获取语音状态',
    MODE_SWITCH_REQUIRES_STOP: '请先结束当前会话，再切换模式。',
    AUDIO_GESTURE_REQUIRED: '请再次点击“开始会话”以启用音频。',
    MISSING_API_KEY: '请在服务器配置 MOSS API 密钥后再使用实时模式。',
    VOICE_SESSION_OCCUPIED: '请先结束其他语音会话。',
    AUDIO_OUTPUT_BUSY: '请先停止其他音频播放。', LEASE_LOST: '已失去音频输出权限，会话已结束。',
    fields: ['状态', '播放代次', '已确认音频块', '当前块已播毫秒', '播放依据', '已听文本', '进行中任务', '用量回执'],
    idle: '未开始', connecting: '连接中', ready: '已就绪', speaking: '说话中', interrupted: '已打断',
    closing: '结束中', closed: '已结束', error: '会话失败', failed: '操作失败',
  },
  'zh-TW': {
    title: '語音實驗室', section: '全雙工即時對話與共同注視', offline: '離線回放', sim: 'MOSS 模擬（零費用）',
    demo: '切換示範角色', startSession: '開始對話', stopSession: '結束對話',
    triggerSilentGesture: '說話時無聲點頭', triggerBargeIn: '打斷並保留任務', reviseTask: '修訂任務 A→B',
    approve: '核准檢查角色模型', cancel: '取消任務', invalidateCoGaze: '模擬捲動使視圖失效',
    targets: ['左側程式碼', '中央卡片', '右側主控台'],
    simInfo: '本機模擬數數，同時檢查角色模型。無需麥克風，不扣費。',
    liveInfo: '付費對話。麥克風音訊將透過本機代理送至 MOSS。',
    keyReady: '即時金鑰已設定', keyMissing: '即時金鑰未設定', limit: '即時上限 {s} 秒',
    outputFree: '輸出可用', outputBusy: '輸出使用中', outputHere: '本次對話使用輸出', unknown: '暫時無法取得語音狀態',
    MODE_SWITCH_REQUIRES_STOP: '請先結束目前的對話，再切換模式。',
    AUDIO_GESTURE_REQUIRED: '請再次點選「開始對話」以啟用音訊。',
    MISSING_API_KEY: '請先在伺服器設定 MOSS API 金鑰，再使用即時模式。',
    VOICE_SESSION_OCCUPIED: '請先結束其他語音對話。',
    AUDIO_OUTPUT_BUSY: '請先停止其他音訊播放。', LEASE_LOST: '已失去音訊輸出權限，對話已結束。',
    fields: ['狀態', '播放代次', '已確認音訊區塊', '目前區塊已播毫秒', '播放依據', '已聽文字', '進行中任務', '用量回條'],
    idle: '尚未開始', connecting: '連線中', ready: '已就緒', speaking: '說話中', interrupted: '已打斷',
    closing: '結束中', closed: '已結束', error: '對話失敗', failed: '操作失敗',
  },
  ja: {
    title: '音声ラボ', section: '全二重ライブ会話と共同注視', offline: 'オフライン再生', sim: 'MOSS 模擬（無料）',
    demo: 'デモキャラに切替', startSession: '会話を開始', stopSession: '会話を終了',
    triggerSilentGesture: '発話中に無言でうなずく', triggerBargeIn: 'タスクを残して中断', reviseTask: 'タスクを変更 A→B',
    approve: 'モデル確認を承認', cancel: 'タスクを中止', invalidateCoGaze: 'スクロールで視点を解除',
    targets: ['左のコード', '中央のカード', '右のコンソール'],
    simInfo: 'ローカルで数を読み上げながらモデルを確認します。マイク不要、無料です。',
    liveInfo: '有料です。マイク音声をローカルプロキシ経由で MOSS に送信します。',
    keyReady: 'Live キー設定済み', keyMissing: 'Live キー未設定', limit: 'Live 最長 {s} 秒',
    outputFree: '出力可能', outputBusy: '出力使用中', outputHere: 'この会話で出力中', unknown: '音声の状態を取得できません',
    MODE_SWITCH_REQUIRES_STOP: '現在の会話を終了してからモードを切り替えてください。',
    AUDIO_GESTURE_REQUIRED: '「会話を開始」をもう一度押して音声を有効にしてください。',
    MISSING_API_KEY: 'Live を使うにはサーバーに MOSS API キーを設定してください。',
    VOICE_SESSION_OCCUPIED: '先に他の音声会話を終了してください。',
    AUDIO_OUTPUT_BUSY: '先に他の音声再生を停止してください。', LEASE_LOST: '音声出力権を失ったため、会話を終了しました。',
    fields: ['状態', '再生世代', '確認済みチャンク', '現在の再生量（ms）', '再生の根拠', '再生済みの文', '実行中のタスク', '利用量'],
    idle: '待機中', connecting: '接続中', ready: '準備完了', speaking: '発話中', interrupted: '中断',
    closing: '終了処理中', closed: '終了', error: '接続失敗', failed: '操作失敗',
  },
  ko: {
    title: '음성 실험실', section: '전이중 실시간 대화와 공동 주시', offline: '오프라인 재생', sim: 'MOSS 모의실험 (무료)',
    demo: '데모 캐릭터로 전환', startSession: '대화 시작', stopSession: '대화 종료',
    triggerSilentGesture: '말하는 중 조용히 끄덕이기', triggerBargeIn: '작업을 유지하고 끼어들기', reviseTask: '작업 수정 A→B',
    approve: '모델 검사 승인', cancel: '작업 취소', invalidateCoGaze: '스크롤로 시선 해제',
    targets: ['왼쪽 코드', '가운데 카드', '오른쪽 콘솔'],
    simInfo: '로컬에서 숫자를 세며 모델을 검사합니다. 마이크 없이 무료로 실행됩니다.',
    liveInfo: '유료 대화입니다. 마이크 오디오가 로컬 프록시를 통해 MOSS로 전송됩니다.',
    keyReady: 'Live 키 설정됨', keyMissing: 'Live 키 미설정', limit: 'Live 최대 {s}초',
    outputFree: '출력 가능', outputBusy: '출력 사용 중', outputHere: '현재 대화에서 출력 중', unknown: '음성 상태를 확인할 수 없습니다',
    MODE_SWITCH_REQUIRES_STOP: '현재 대화를 종료한 후 모드를 전환하세요.',
    AUDIO_GESTURE_REQUIRED: '오디오를 켜려면 ‘대화 시작’을 다시 누르세요.',
    MISSING_API_KEY: 'Live를 사용하려면 서버에 MOSS API 키를 설정하세요.',
    VOICE_SESSION_OCCUPIED: '다른 음성 대화를 먼저 종료하세요.',
    AUDIO_OUTPUT_BUSY: '다른 오디오 재생을 먼저 중지하세요.', LEASE_LOST: '오디오 출력 권한을 잃어 대화를 종료했습니다.',
    fields: ['상태', '재생 세대', '확인된 청크', '현재 청크 재생량(ms)', '재생 근거', '재생된 텍스트', '진행 중인 작업', '사용량'],
    idle: '대기 중', connecting: '연결 중', ready: '준비 완료', speaking: '발화 중', interrupted: '중단됨',
    closing: '종료 중', closed: '종료됨', error: '대화 실패', failed: '작업 실패',
  },
};

const memoryCopy = {
  en: {
    title: 'Memory & Notes', permanent: 'Permanent memory', tasks: 'Tasks', save: 'Save', saved: 'Memory saved.',
    empty: 'No tasks yet.', clear: 'Clear', dismiss: 'Dismiss', reset: 'Safe reset', retry: 'Retry',
    resume: 'Resume', savedRevision: 'Saved', activeRevision: 'Active in session',
    active: 'Active', paused: 'Paused', queued: 'Queued', completed: 'Completed', cancelled: 'Cancelled', failed: 'Failed',
    hint: 'Clears memory and history. Keeps active, queued and paused tasks with their notes.',
    summary: 'Memory cleared. Tasks removed: {removed} · Kept: {kept}.',
    budget: 'Over budget ({used}/{limit}). Shorten the text and save again.',
    conflict: 'Memory changed. Review the latest version before saving again.',
    latest: 'Latest saved text', unavailable: 'Memory unavailable.', rejected: 'Could not update this task. Refresh and try again.',
  },
  'zh-CN': {
    title: '记忆与笔记', permanent: '永久记忆', tasks: '任务', save: '保存', saved: '已保存记忆。',
    empty: '暂无任务。', clear: '清除', dismiss: '移除', reset: '安全重置', retry: '重试',
    resume: '继续', savedRevision: '已保存', activeRevision: '当前会话使用中',
    active: '进行中', paused: '已暂停', queued: '排队中', completed: '已完成', cancelled: '已取消', failed: '失败',
    hint: '清除记忆和历史，保留进行中、排队中和已暂停的任务及笔记。',
    summary: '已清除记忆，移除 {removed} 个任务，保留 {kept} 个。',
    budget: '已超出上限（{used}/{limit}），请精简后再保存。',
    conflict: '记忆有更新，请核对最新内容后再保存。',
    latest: '最新保存的内容', unavailable: '记忆暂不可用。', rejected: '无法更新此任务，请刷新后重试。',
  },
  'zh-TW': {
    title: '記憶與筆記', permanent: '永久記憶', tasks: '任務', save: '儲存', saved: '已儲存記憶。',
    empty: '目前沒有任務。', clear: '清除', dismiss: '移除', reset: '安全重設', retry: '重試',
    resume: '繼續', savedRevision: '已儲存', activeRevision: '目前對話使用中',
    active: '進行中', paused: '已暫停', queued: '排隊中', completed: '已完成', cancelled: '已取消', failed: '失敗',
    hint: '清除記憶與歷史，保留進行中、排隊中和已暫停的任務與筆記。',
    summary: '已清除記憶，移除 {removed} 個任務，保留 {kept} 個。',
    budget: '已超出上限（{used}/{limit}），請精簡後再儲存。',
    conflict: '記憶已更新，請核對最新內容後再儲存。',
    latest: '最新儲存的內容', unavailable: '記憶暫時無法使用。', rejected: '無法更新此任務，請重新整理後再試。',
  },
  ja: {
    title: '記憶とメモ', permanent: '長期記憶', tasks: 'タスク', save: '保存', saved: '記憶を保存しました。',
    empty: 'タスクはありません。', clear: '消去', dismiss: '削除', reset: '安全にリセット', retry: '再試行',
    resume: '再開', savedRevision: '保存済み', activeRevision: '現在のセッションで使用中',
    active: '実行中', paused: '一時停止中', queued: '待機中', completed: '完了', cancelled: '中止', failed: '失敗',
    hint: '記憶と履歴を消去し、実行中・待機中・一時停止中のタスクとメモを残します。',
    summary: '記憶を消去しました。タスクは{removed}件削除し、{kept}件残しました。',
    budget: '上限を超えました（{used}/{limit}）。短くして再度保存してください。',
    conflict: '記憶が更新されました。最新の内容を確認してから再度保存してください。',
    latest: '最新の保存内容', unavailable: '記憶を利用できません。', rejected: 'タスクを更新できません。再読み込みしてお試しください。',
  },
  ko: {
    title: '기억과 메모', permanent: '영구 기억', tasks: '작업', save: '저장', saved: '기억을 저장했습니다.',
    empty: '작업이 없습니다.', clear: '지우기', dismiss: '삭제', reset: '안전하게 초기화', retry: '다시 시도',
    resume: '재개', savedRevision: '저장됨', activeRevision: '현재 세션에서 사용 중',
    active: '진행 중', paused: '일시 정지', queued: '대기 중', completed: '완료', cancelled: '취소됨', failed: '실패',
    hint: '기억과 기록을 지우고 진행 중, 대기 중, 일시 정지된 작업과 메모는 유지합니다.',
    summary: '기억을 지웠습니다. 작업 {removed}개 삭제, {kept}개 유지.',
    budget: '한도를 초과했습니다({used}/{limit}). 내용을 줄여 다시 저장하세요.',
    conflict: '기억이 변경되었습니다. 최신 내용을 확인한 후 다시 저장하세요.',
    latest: '최근 저장된 내용', unavailable: '기억을 사용할 수 없습니다.', rejected: '작업을 업데이트할 수 없습니다. 새로고침 후 다시 시도하세요.',
  },
};

export { copy, liveCopy, memoryCopy };

const writableTask = task => ['active', 'paused', 'queued'].includes(task.status);

// Match server/companionMemory.ts without importing Node's filesystem into Studio.
function memoryUnits(text) {
  const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
  let chars = 0;
  const words = text.trim().replace(cjk, () => { chars++; return ' '; }).match(/[^\s\p{P}]+/gu);
  return (words?.length ?? 0) + Math.ceil(chars / 2);
}

function createMemoryDrawer(drawer, actions) {
  const find = selector => drawer.querySelector(selector);
  const editor = find('[data-memory-permanent]');
  const budget = find('[data-memory-units]');
  const feedback = find('[data-memory-feedback]');
  const latest = find('[data-memory-latest]');
  const tasks = find('[data-memory-tasks]');
  const save = find('[data-memory-action="savePermanent"]');
  const reset = find('[data-memory-action="resetMemory"]');
  const retry = find('[data-memory-action="refreshMemory"]');
  let memory, labels, message, draftBase, busy = false;

  function showMessage(key, values = {}) {
    message = key && { key, values };
    feedback.textContent = key ? labels[key].replace(/\{(\w+)\}/g, (_, name) => values[name]) : '';
    feedback.classList.toggle('lab-error', !!key && !['saved', 'summary'].includes(key));
  }

  function readout() {
    if (!memory) return;
    const { permanentMemory: saved, limits } = memory;
    const used = editor.value === saved.text ? saved.units : memoryUnits(editor.value);
    budget.textContent = used + ' / ' + limits.permanentMemoryUnits;
    budget.classList.toggle('lab-error', used > limits.permanentMemoryUnits);
    latest.hidden = draftBase === undefined || draftBase === saved.text;
    latest.textContent = latest.hidden ? '' : labels.latest + ' · ' + (saved.text || '—');
  }

  function taskRow(task) {
    const item = document.createElement('li');
    const title = document.createElement('strong');
    title.textContent = '#' + task.taskId + ' · ' + task.title;
    const status = document.createElement('span');
    status.className = 'lab-memory-badge';
    status.textContent = labels[task.status] ?? task.status;
    item.append(title, status);
    function taskAction(key, attribute) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset[attribute] = task.taskId;
      button.textContent = labels[key];
      button.setAttribute('aria-label', labels[key] + ' #' + task.taskId);
      button.onclick = () => run(key + 'Task', task.taskId);
      item.append(button);
    }
    if (task.status === 'paused') taskAction('resume', 'memoryResumeTask');
    if (['paused', 'queued'].includes(task.status)) taskAction('dismiss', 'memoryDismissTask');
    for (const note of task.notes) {
      const row = document.createElement('div');
      const text = document.createElement('span');
      text.textContent = '[' + note.slot + '] ' + note.text;
      const units = document.createElement('span');
      units.className = 'lab-memory-badge';
      units.dataset.memoryNoteUnits = note.slot;
      units.textContent = note.units + '/' + memory.limits.unitsPerNote;
      row.append(text, units);
      if (writableTask(task)) {
        const clear = document.createElement('button');
        clear.type = 'button';
        clear.dataset.memoryClearNote = note.slot;
        clear.dataset.taskId = task.taskId;
        clear.textContent = labels.clear;
        clear.setAttribute('aria-label', labels.clear + ' #' + task.taskId + ' [' + note.slot + ']');
        clear.onclick = () => run('clearTaskNote', task.taskId, note.slot);
        row.append(clear);
      }
      item.append(row);
    }
    return item;
  }

  function render() {
    for (const node of drawer.querySelectorAll('[data-memory-label]')) {
      node.textContent = labels[node.dataset.memoryLabel];
    }
    find('.lab-memory-body').hidden = !memory;
    retry.hidden = !!memory;
    if (memory) {
      const count = memory.tasks.filter(writableTask).length;
      const revisions = find('[data-memory-revisions]');
      const applied = memory.appliedMemoryRevision;
      revisions.hidden = applied == null || applied === memory.revision;
      revisions.textContent = revisions.hidden ? '' :
        labels.savedRevision + ' #' + memory.revision + ' · ' + labels.activeRevision + ' #' + applied;
      find('[data-memory-badge]').textContent = memory.permanentMemory.units + '/' +
        memory.limits.permanentMemoryUnits + ' · ' + labels.tasks + ' ' + count;
      tasks.replaceChildren(...memory.tasks.map(taskRow));
      find('[data-memory-label="empty"]').hidden = memory.tasks.length > 0;
      readout();
    }
    showMessage(memory ? message?.key : 'unavailable', message?.values);
  }

  async function run(action, ...args) {
    if (busy) return;
    busy = true;
    editor.readOnly = true;
    for (const button of drawer.querySelectorAll('button')) button.disabled = true;
    showMessage();
    try {
      if (!await actions[action](...args)) showMessage('unavailable');
    } catch (error) {
      if (error.code === 'MEMORY_BUDGET_EXCEEDED') showMessage('budget', error);
      else if (error.code === 'REVISION_CONFLICT') showMessage('conflict');
      else showMessage('rejected');
    } finally {
      busy = false;
      editor.readOnly = false;
      for (const button of drawer.querySelectorAll('button')) button.disabled = false;
      if (feedback.textContent) feedback.scrollIntoView({ block: 'nearest' });
    }
  }

  editor.onkeydown = editor.onkeyup = event => event.stopPropagation();
  editor.oninput = () => {
    if (editor.value === memory.permanentMemory.text) draftBase = undefined;
    else draftBase ??= memory.permanentMemory.text;
    showMessage();
    readout();
  };
  save.onclick = () => run('savePermanentMemory', editor.value);
  reset.onclick = () => run('resetMemory');
  retry.onclick = () => run('refreshMemory');
  return {
    localize() {
      labels = memoryCopy[document.documentElement.lang] ?? memoryCopy.en;
      render();
    },
    update(next, receipt) {
      memory = next;
      if (draftBase === undefined || editor.value === next.permanentMemory.text || receipt) {
        editor.value = next.permanentMemory.text;
        draftBase = undefined;
      }
      if (receipt) showMessage(receipt.saved ? 'saved' : 'summary', receipt);
      else if (draftBase !== undefined && draftBase !== next.permanentMemory.text) showMessage('conflict');
      else showMessage();
      render();
    },
  };
}

const fields = ['status', 'generation', 'ackedChunks', 'playedAudioMs', 'evidenceTier', 'heardText', 'activeTasks', 'lastUsage'];

export function createLabPanel({ onFile, onPlay, onCut, onCheck, onCancel, onClose, getPetPreviewUrl,
  demoId, canSelect, canFocus, onMode, actions }) {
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
      <details class="lab-live">
        <summary></summary>
        <div class="lab-modes" role="group">
          <button type="button" data-voice-mode="offline"></button>
          <button type="button" data-voice-mode="sim"></button>
          <button type="button" data-voice-mode="moss-live">MOSS Live 1.1</button>
        </div>
        <div class="lab-session" hidden>
          <p class="lab-notice"></p>
          <p class="lab-health" role="status"></p>
          <button type="button" data-voice-action="selectDemo"></button>
          <div class="lab-actions">
            <button type="button" data-voice-action="startSession"></button>
            <button type="button" data-voice-action="stopSession"></button>
            <button type="button" data-voice-action="triggerSilentGesture"></button>
            <button type="button" data-voice-action="triggerBargeIn"></button>
            <button type="button" data-voice-action="reviseTask"></button>
            <button type="button" data-voice-action="approve"></button>
            <button type="button" data-voice-action="cancel"></button>
          </div>
          <div class="lab-targets">
            <button type="button" data-voice-target="0"></button>
            <button type="button" data-voice-target="1"></button>
            <button type="button" data-voice-target="2"></button>
          </div>
          <button type="button" data-voice-action="invalidateCoGaze"></button>
          <p class="lab-error" role="alert" hidden></p>
          <dl data-voice-telemetry>${fields.map(key => `<dt></dt><dd data-field="${key}"></dd>`).join('')}</dl>
          <details class="lab-memory" data-voice-memory>
            <summary><span data-memory-label="title"></span> <span class="lab-memory-badge" data-memory-badge></span></summary>
            <button type="button" data-memory-action="refreshMemory" data-memory-label="retry"></button>
            <div class="lab-memory-body" hidden>
              <p data-memory-revisions role="status" hidden></p>
              <label for="lab-permanent" data-memory-label="permanent"></label>
              <textarea id="lab-permanent" rows="3" data-memory-permanent aria-describedby="lab-memory-units"></textarea>
              <p data-memory-latest hidden></p>
              <div class="lab-row">
                <output id="lab-memory-units" for="lab-permanent" data-memory-units></output>
                <button type="button" data-memory-action="savePermanent" data-memory-label="save"></button>
              </div>
              <h3 data-memory-label="tasks"></h3>
              <p data-memory-label="empty"></p>
              <ul data-memory-tasks></ul>
              <div class="lab-row">
                <p id="lab-memory-hint" data-memory-label="hint"></p>
                <button type="button" data-memory-action="resetMemory" data-memory-label="reset" aria-describedby="lab-memory-hint"></button>
              </div>
            </div>
            <p data-memory-feedback role="status"></p>
          </details>
        </div>
      </details>
      <div class="lab-offline">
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
  const section = find('.lab-live');
  const memoryDrawer = createMemoryDrawer(find('.lab-memory'), actions);
  const controls = Object.fromEntries([...section.querySelectorAll('[data-voice-action]')]
    .map(button => [button.dataset.voiceAction, button]));
  const modes = section.querySelectorAll('[data-voice-mode]');
  const targets = section.querySelectorAll('[data-voice-target]');
  const alert = find('.lab-session .lab-error');
  let snapshot = actions.getTelemetry();
  let liveLabels;

  function renderLive() {
    const { mode, status, activeTasks, lastError, focus, health, leaseActive, notice } = snapshot;
    const offline = mode === 'offline';
    const running = !['idle', 'closed', 'error'].includes(status);
    const ready = ['ready', 'speaking', 'interrupted'].includes(status);
    find('h2').textContent = offline ? labels.title : liveLabels.title;
    find('.lab-offline').hidden = !offline;
    find('.lab-session').hidden = offline;
    for (const tab of modes) {
      const selected = tab.dataset.voiceMode === mode;
      tab.setAttribute('aria-pressed', String(selected));
    }
    if (offline) return;
    find('.lab-notice').textContent = mode === 'sim' ? liveLabels.simInfo : liveLabels.liveInfo;
    const output = leaseActive ? liveLabels.outputHere :
      health?.occupied || health?.lease ? liveLabels.outputBusy : liveLabels.outputFree;
    const conditions = health ? [health.liveConfigured ? liveLabels.keyReady : liveLabels.keyMissing,
      liveLabels.limit.replace('{s}', health.maxLiveDurationSec), output] : [liveLabels.unknown];
    find('.lab-health').textContent = conditions.join(' · ');
    controls.selectDemo.disabled = !canSelect || running;
    controls.startSession.hidden = running;
    controls.stopSession.hidden = !running;
    controls.stopSession.disabled = status === 'closing';
    controls.triggerSilentGesture.disabled = !ready;
    controls.triggerBargeIn.disabled = status !== 'speaking';
    controls.reviseTask.disabled = !ready || !activeTasks.some(task => mode !== 'sim' || task.taskId === 'A');
    controls.approve.hidden = !activeTasks.some(task => task.status === 'proposed');
    controls.cancel.hidden = !activeTasks.length;
    for (const target of targets) target.disabled = !ready || !canFocus;
    controls.invalidateCoGaze.disabled = !focus;
    const issue = notice ?? lastError;
    alert.hidden = !issue;
    alert.textContent = issue ? liveLabels[issue] ?? liveLabels.failed + ' · ' + issue : '';
    for (const key of fields) {
      const cell = find(`[data-field="${key}"]`);
      let value = snapshot[key];
      if (key === 'activeTasks') value = activeTasks.map(task => task.taskId).join(', ');
      if (key === 'lastUsage' && value) value = JSON.stringify(value);
      if (key === 'status') value = liveLabels[status];
      cell.textContent = value === '' || value == null ? '—' : String(value);
    }
  }

  function updateLive(next) {
    if (next.mode !== snapshot.mode) section.open = true;
    snapshot = next;
    renderLive();
  }

  async function perform(action, ...args) {
    try {
      await actions[action](...args);
    } catch (error) {
      if (snapshot.status === 'closing' || snapshot.status === 'closed') return;
      alert.hidden = false;
      alert.textContent = liveLabels[snapshot.lastError] ?? liveLabels.failed;
      console.error('Voice lab action failed', error);
    }
  }
  for (const tab of modes) tab.onclick = () => onMode(tab.dataset.voiceMode);
  for (const [action, button] of Object.entries(controls)) button.onclick = () => perform(action);
  for (const target of targets) target.onclick = () => perform('setCoGazeTarget', Number(target.dataset.voiceTarget));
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
    liveLabels = liveCopy[document.documentElement.lang] ?? liveCopy.en;
    find('.lab-live > summary').textContent = liveLabels.section;
    memoryDrawer.localize();
    find('.lab-modes').setAttribute('aria-label', liveLabels.section);
    for (const tab of modes) {
      if (tab.dataset.voiceMode !== 'moss-live') tab.textContent = liveLabels[tab.dataset.voiceMode];
    }
    for (const [action, button] of Object.entries(controls)) {
      button.textContent = action === 'selectDemo' ? liveLabels.demo + ' · ' + demoId : liveLabels[action];
    }
    targets.forEach((target, index) => { target.textContent = liveLabels.targets[index]; });
    section.querySelectorAll('dt').forEach((term, index) => { term.textContent = liveLabels.fields[index]; });
    renderLive();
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
  return { update, updateLive, updateMemory: memoryDrawer.update, destroy };
}
