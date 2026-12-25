import type { Locale } from '../i18n/translations';

export const CAPSULE_TERMS: Record<Locale, string> = {
  'zh-CN': '胶囊角色可署名用于非商业宣传。商业推广及其他商用须事先取得原作者书面授权。',
  'zh-TW': '膠囊角色可署名用於非商業宣傳。商業推廣及其他商用須事先取得原作者書面授權。',
  'en': 'Capsule characters may be used for non-commercial promotion with credit. Commercial promotion and other commercial uses require the original creator’s prior written permission.',
  'ja': '原作者を明記すれば、カプセルのキャラクターを非営利の宣伝に使用できます。商業広告を含む商用利用には、事前に原作者の書面による許諾が必要です。',
  'ko': '원작자를 명시하면 캡슐 캐릭터를 비상업적 홍보에 사용할 수 있습니다. 상업 광고 등 영리 목적의 사용에는 원작자의 사전 서면 허가가 필요합니다.'
};

export const SLOT_COPY: Record<
  Locale,
  { label: string; title: string; dialogTitle: string; dialogBody: string; dialogOk: string }
> = {
  'zh-CN': {
    label: '申请入驻',
    title: '想把你的角色放进这个胶囊？点一下复制 Prompt',
    dialogTitle: '提示词复制成功',
    dialogBody: '打开 Antigravity，把这段提示词发给它。它会先向你要角色设定图。通过角色胶囊申请表提交完整人设、设定图和原作者授权声明，获维护者特批后再开 PR。',
    dialogOk: '好的',
  },
  'zh-TW': {
    label: '申請入駐',
    title: '想把你的角色放進這個膠囊？點一下複製 Prompt',
    dialogTitle: '提示詞複製成功',
    dialogBody: '打開 Antigravity，把這段提示詞發給它。它會先向你索取角色設定圖。透過角色膠囊申請表提交完整人設、設定圖及原作者授權聲明，獲維護者特批後再開 PR。',
    dialogOk: '好的',
  },
  en: {
    label: 'Apply to join',
    title: 'Want your character in this capsule? Click to copy the prompt',
    dialogTitle: 'Prompt copied',
    dialogBody: 'Open Antigravity and paste this prompt. It will ask you for a character design sheet first. Use the capsule application to submit a complete bio, design sheet and rights declaration from the original creator. Wait for maintainer approval before opening a PR.',
    dialogOk: 'Got it',
  },
  ja: {
    label: '掲載申請',
    title: 'このカプセルにキャラを載せたい？クリックでプロンプトをコピー',
    dialogTitle: 'プロンプトをコピーしました',
    dialogBody: 'Antigravity を開いて、このプロンプトを送ってください。先にキャラクター設定画を求めます。カプセル申請フォームに詳しいプロフィール、設定画、原作者の権利・許諾声明を添えてください。メンテナの承認後に PR を出してください。',
    dialogOk: 'OK',
  },
  ko: {
    label: '입점 신청',
    title: '이 캡슐에 캐릭터를 올리고 싶다면 클릭해서 프롬프트를 복사하세요',
    dialogTitle: '프롬프트를 복사했습니다',
    dialogBody: 'Antigravity를 열고 이 프롬프트를 붙여넣으세요. 먼저 캐릭터 설정 그림을 요청합니다. 캡슐 신청서에 상세 프로필, 설정화, 원작자의 권리 및 이용 허락 선언을 첨부하세요. 관리자의 승인 후 PR을 열어 주세요.',
    dialogOk: '확인',
  },
};

export const SPLIT_GUIDE: Record<Locale, string> = {
  'zh-CN': '任何 Agent 都可编排流程。完整且对齐的 RGBA 图层或有效的 batch_split.py 缓存可直接复用，跳过相应生成步骤，仍需检查。重绘或补件优先通过 batch_split.py 使用 Nano Banana 3 原生 RGBA 输出。工具不可用、调用失败或配额耗尽时，即使已配置密钥也要暂停。按 SKILL.md 说明如何在本机私下设置 GEMINI_API_KEY，切勿要求公开密钥。建议先恢复服务或提供对齐图层。切换模型或从不透明 JPG 抠图前，须说明错位和边缘瑕疵风险并取得明确同意。QA 时如实列出降级或未验证的图层。平面全身图用四轮拆件生成最多 21 个角色部件和 1 张背景。首轮补齐遮挡区，脸后沿用后颈发色的暗部。每次替换图层都检查 rear_hair.png，再看 compare.jpg 的左右眼和发根，补齐口型与闭眼后测试转头。',
  'zh-TW': '任何 Agent 都能安排流程。若已有完整且對齊的 RGBA 圖層或有效的 batch_split.py 快取，請直接沿用並檢查，不必重新產生。重繪或補件時，優先透過 batch_split.py 使用 Nano Banana 3 原生 RGBA 輸出。工具無法使用、呼叫失敗或配額用盡時，即使已設定金鑰也要暫停。請依 SKILL.md 說明如何在本機私下設定 GEMINI_API_KEY，切勿要求公開金鑰。建議先恢復服務或提供已對齊的圖層。改用其他模型或從不透明 JPG 去背前，務必說明圖層錯位和邊緣瑕疵的風險，並取得明確同意。在 QA 中如實列出品質降低或尚未驗證的圖層。平面全身圖用四輪拆件產生最多 21 個角色部件和 1 張背景。首輪補齊遮擋區，臉後沿用後頸髮色的暗部。每次替換圖層都檢查 rear_hair.png，再看 compare.jpg 的左右眼和髮根，補齊口型與閉眼後測試轉頭。',
  en: 'Any agent can coordinate this workflow. Reuse and verify complete aligned RGBA layers or valid batch_split.py cache entries. Skip generation for those parts. For redraws and missing parts, prefer native RGBA output from Nano Banana 3 via batch_split.py. If no backend is available, a call fails or quota runs out, pause even with a configured key. Follow SKILL.md to explain private local GEMINI_API_KEY setup. Never ask anyone to post the key. Recommend restoring access or supplying aligned layers. Explain alignment and edge risks and obtain explicit consent before switching models or keying an opaque JPG. Report degraded or unverified layers in QA. For flat art, use four passes for up to 21 parts and one background. Paint through occlusions from the first pass, matching the nape shadow behind the face. Check rear_hair.png after each replacement and compare.jpg for eyes and roots. Add mouth shapes and closed eyes, then test head turns.',
  ja: '進行管理はどの Agent でも構いません。位置の合った RGBA レイヤーがすべて揃っている場合や、batch_split.py の有効なキャッシュがある場合は、該当する素材を再生成せずに検証して使ってください。原画の描き直しや不足パーツの生成には、まず batch_split.py で Nano Banana 3 のネイティブ RGBA 出力を使います。利用できるツールがない場合や、処理の失敗、利用上限への到達時は、キーが設定済みでも一時停止します。SKILL.md に従い、GEMINI_API_KEY を手元の環境に設定する方法を案内し、キーの公開は求めないでください。まず利用の再開を待つか、位置合わせ済みのレイヤーを用意するよう勧めます。別のモデルへの切り替えや不透明な JPG からの切り抜きは、位置ずれや輪郭の乱れのリスクを説明し、明示的な同意を得てから行います。品質が落ちたレイヤーや未検証のレイヤーは QA で明記してください。全身絵は4パスで最大21パーツと背景1枚に分割します。最初から隠れた部分を補い、顔の裏の髪は襟足の陰に合わせます。差し替えごとに rear_hair.png、次に compare.jpg で目と髪の根元を確認し、口形と閉じ目を追加して首振りを試します。',
  ko: '어떤 Agent든 작업을 진행할 수 있습니다. 정렬된 RGBA 레이어가 모두 있거나 유효한 batch_split.py 캐시가 있으면 해당 자료를 검증한 뒤 다시 생성하지 않고 사용하세요. 원화를 다시 그리거나 빠진 부품을 생성할 때는 batch_split.py로 Nano Banana 3의 네이티브 RGBA 출력을 우선 사용하세요. 사용 가능한 도구가 없거나 호출에 실패하거나 할당량을 모두 썼다면 키가 설정되어 있어도 작업을 멈추세요. SKILL.md에 따라 로컬 환경에서 GEMINI_API_KEY를 비공개로 설정하는 방법을 안내하고 키 공개를 요구하지 마세요. 먼저 서비스가 복구될 때까지 기다리거나 정렬된 레이어를 제공하도록 권하세요. 다른 모델을 사용하거나 불투명한 JPG에서 배경을 제거하기 전에 위치가 어긋나거나 윤곽이 손상될 위험을 설명하고 명시적인 동의를 받으세요. 품질이 떨어졌거나 검증하지 못한 레이어는 QA에서 정확히 밝히세요. 전신 그림은 4단계로 최대 21개 부품과 배경 한 장으로 분리합니다. 첫 단계부터 가린 부분을 채우고 얼굴 뒤 머리색은 목덜미의 음영에 맞추세요. 교체할 때마다 rear_hair.png를 확인하고 compare.jpg에서 눈과 모근을 확인하세요. 입 모양과 감은 눈을 추가한 뒤 고개를 돌려 보세요.',
};

export const WORKSHOP_DIALOG: Record<
  Locale,
  { dialogTitle: string; dialogBody: string; dialogOk: string }
> = {
  'zh-CN': {
    dialogTitle: '提示词复制成功',
    dialogBody:
      '打开 Antigravity，把这段提示词发给它。它会先向你要角色设定图。做好后把视频或图片发到 B 站或 X，在评论区 @ 作者。创意工坊这个展位先到先得。',
    dialogOk: '好的',
  },
  'zh-TW': {
    dialogTitle: '提示詞複製成功',
    dialogBody:
      '打開 Antigravity，把這段提示詞發給它。它會先向你索取角色設定圖。做好後把影片或圖片發到 B 站或 X，在留言區 @ 作者。創意工坊這個展位先到先得。',
    dialogOk: '好的',
  },
  en: {
    dialogTitle: 'Prompt copied',
    dialogBody:
      'Open Antigravity and paste this prompt. It will ask you for a character design sheet first. Then post a video or image on Bilibili or X and @ the author in the comments. The workshop spot is first come, first served.',
    dialogOk: 'Got it',
  },
  ja: {
    dialogTitle: 'プロンプトをコピーしました',
    dialogBody:
      'Antigravity を開いて、このプロンプトを送ってください。先にキャラクター設定画を求めます。できたら動画か画像を Bilibili か X に投稿し、コメントで作者を @ してください。工房の枠は先着順です。',
    dialogOk: 'OK',
  },
  ko: {
    dialogTitle: '프롬프트를 복사했습니다',
    dialogBody:
      'Antigravity를 열고 이 프롬프트를 붙여넣으세요. 먼저 캐릭터 설정 그림을 요청합니다. 끝나면 영상이나 이미지를 빌리빌리 또는 X에 올리고 댓글에서 작성자를 @ 하세요. 공방 자리는 선착순입니다.',
    dialogOk: '확인',
  },
};

export const ANTIGRAVITY_PROMPT: Record<Locale, string> = {
  'zh-CN':
    '克隆 https://github.com/Misakago/langcore-live2d-studio ，阅读并严格按照仓库里的 nb3-live2d-studio skill（.agents/skills/nb3-live2d-studio/SKILL.md）把角色做出来。开始之前先向我索要角色设定图。',
  'zh-TW':
    '克隆 https://github.com/Misakago/langcore-live2d-studio ，閱讀並嚴格按照倉庫裡的 nb3-live2d-studio skill（.agents/skills/nb3-live2d-studio/SKILL.md）把角色做出來。開始之前先向我索取角色設定圖。',
  en:
    'Clone https://github.com/Misakago/langcore-live2d-studio and follow the nb3-live2d-studio skill at .agents/skills/nb3-live2d-studio/SKILL.md exactly. Before you start, ask me for a character design sheet.',
  ja:
    'https://github.com/Misakago/langcore-live2d-studio をクローンし、.agents/skills/nb3-live2d-studio/SKILL.md の nb3-live2d-studio skill に厳密に従ってキャラを作ってください。始める前に、キャラクター設定画を私に求めてください。',
  ko:
    'https://github.com/Misakago/langcore-live2d-studio 를 클론하고 .agents/skills/nb3-live2d-studio/SKILL.md 의 nb3-live2d-studio skill을 그대로 따라 캐릭터를 만드세요. 시작하기 전에 캐릭터 설정 그림을 요청하세요.',
};

export const WORKSHOP_URL = 'https://github.com/Misakago/langcore-live2d-studio/discussions';
export const APPLICATION_URL = 'https://github.com/Misakago/langcore-live2d-studio/issues/new?template=05-capsule-slot.yml';

export function getPrompt(locale: Locale, variant: 'capsule' | 'workshop'): string {
  return variant === 'workshop'
    ? [ANTIGRAVITY_PROMPT[locale], SPLIT_GUIDE[locale]].join('\n')
    : [ANTIGRAVITY_PROMPT[locale], SPLIT_GUIDE[locale], CAPSULE_TERMS[locale]].join('\n');
}
