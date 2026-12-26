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
  'zh-CN': '已有透明分层时先检查对齐。任意 Agent 均可编排流程，但母图重绘与拆件应使用 Nano Banana 3（优先运行 batch_split.py 原生透明拆件），勿静默降级为其他模型或不透明 JPG 抠图；若无可用 Nano Banana 3（或限额失败）且未配置 GEMINI_API_KEY，先按 SKILL.md 暂停并给出配置步骤，询问用户先配置 Key（推荐）还是知晓风险后降级继续。平面全身图用四轮拆件生成最多 21 个角色部件和 1 张背景。首轮补齐遮挡区，脸后沿用后颈发色的暗部。每次替换图层都检查 rear_hair.png，再看 compare.jpg 的左右眼和发根，补齐口型与闭眼后测试转头。',
  'zh-TW': '已有透明分層時先檢查對齊。任意 Agent 皆可編排流程，但母圖重繪與拆件應使用 Nano Banana 3（優先執行 batch_split.py 原生透明拆件），勿靜默降級為其他模型或不透明 JPG 摳圖；若無可用 Nano Banana 3（或限額失敗）且未設定 GEMINI_API_KEY，先依 SKILL.md 暫停並提供設定步驟，詢問使用者先設定 Key（推薦）還是知曉風險後降級繼續。平面全身圖用四輪拆件產生最多 21 個角色部件和 1 張背景。首輪補齊遮擋區，臉後沿用後頸髮色的暗部。每次替換圖層都檢查 rear_hair.png，再看 compare.jpg 的左右眼和髮根，補齊口型與閉眼後測試轉頭。',
  en: 'Check existing layers first. Any agent may orchestrate the workflow, but use Nano Banana 3 (prefer batch_split.py native RGBA splitting) for redraws and splitting—do not silently fall back to non-NB3 models or opaque JPG keying; if Nano Banana 3 is unavailable (or fails/hits quota) and GEMINI_API_KEY is unset, pause per SKILL.md, show the setup steps, and ask whether to configure the key (recommended) or proceed with a best-effort fallback. For flat art, use four passes for up to 21 parts and one background. Paint through occlusions from the first pass, matching the nape shadow behind the face. Check rear_hair.png after each replacement and compare.jpg for eyes and roots. Add mouth shapes and closed eyes, then test head turns.',
  ja: '既存のレイヤーを確認。進行管理は任意の Agent で構いませんが、原画の描き直しと分割には Nano Banana 3（batch_split.py のネイティブ透過分割を優先）を使い、他モデルや不透明 JPG の切り抜きへ無断でフォールバックしないでください。Nano Banana 3 が使えない（または上限・失敗）かつ GEMINI_API_KEY 未設定なら、SKILL.md に従い一時停止して設定手順を示し、Key を設定するか（推奨）リスク承知で簡易フォールバックするか確認してください。全身絵は4パスで最大21パーツと背景1枚に分割します。最初から隠れた部分を補い、顔の裏の髪は襟足の陰に合わせます。差し替えごとに rear_hair.png、次に compare.jpg で目と髪の根元を確認し、口形と閉じ目を追加して首振りを試します。',
  ko: '기존 레이어를 먼저 확인하세요. 워크플로 오케스트레이션은 어떤 Agent든 가능하지만, 마스터 리드로우와 레이어 분리는 Nano Banana 3(batch_split.py 네이티브 RGBA 분리 권장)를 사용하며 다른 모델이나 불투명 JPG 누끼로 임의 대체하지 마세요. Nano Banana 3를 사용할 수 없거나(또는 실패·한도 초과) GEMINI_API_KEY가 미설정이면 SKILL.md에 따라 멈추고 설정 방법을 안내한 뒤 Key를 설정할지(권장) 위험을 감수하고 대체 진행할지 확인하세요. 전신 그림은 4단계로 최대 21개 부품과 배경 한 장으로 분리합니다. 첫 단계부터 가린 부분을 채우고 얼굴 뒤 머리색은 목덜미의 음영에 맞추세요. 교체할 때마다 rear_hair.png를 확인하고 compare.jpg에서 눈과 모근을 확인하세요. 입 모양과 감은 눈을 추가한 뒤 고개를 돌려 보세요.',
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
