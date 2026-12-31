> [!WARNING]
> **보안 경고: 공식 배포를 사칭하는 Windows 설치 파일에 주의하세요.** 제3자가 배포한 `LangCore-Live2D-Studio-x64.7z`와 그 안의 `LangCore-Live2D-Studio-x64.exe`는 이 프로젝트에서 배포한 파일이 아니며, 악성코드가 포함된 것으로 의심됩니다. 다운로드하거나 실행하지 마세요.
>
> [공식 저장소](https://github.com/Misakago/langcore-live2d-studio), [공식 릴리스](https://github.com/Misakago/langcore-live2d-studio/releases), 또는 이 README에 안내된 사이트만 이용하세요. 이미 의심스러운 실행 파일을 실행했다면 해당 기기의 네트워크 연결을 끊고 신뢰할 수 있는 보안 도구로 전체 검사를 진행하세요.

<div align="center">

<p>
  <a href="../README.md">简体中文</a> ·
  <a href="./README.zh-TW.md">繁體中文</a> ·
  <a href="../README.en.md">English</a> ·
  <a href="./README.ja.md">日本語</a> ·
  <strong>한국어</strong>
</p>

# LangCore Live2D Studio

<p align="center">
  <a href="https://deepmind.google/models/nano-banana/nano-banana-3/"><img src="./nano-banana.svg" alt="Nano Banana 3" width="64" height="64" /></a>
</p>

<p align="center">
  <a href="https://github.com/Misakago/langcore-live2d-studio/releases/latest"><img src="https://img.shields.io/github/v/release/Misakago/langcore-live2d-studio?style=for-the-badge&amp;label=Release&amp;color=7c3aed" alt="최신 릴리스" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/"><img src="https://img.shields.io/badge/Live%20Demo-Try%20Now-2557D6?style=for-the-badge&amp;logo=cloudflare&amp;logoColor=white" alt="온라인 데모" /></a>
  <a href="https://github.com/Misakago/langcore-live2d-studio/stargazers"><img src="https://img.shields.io/github/stars/Misakago/langcore-live2d-studio?style=for-the-badge&amp;label=Stars&amp;color=f59e0b" alt="GitHub Stars" /></a>
  <a href="../LICENSE"><img src="https://img.shields.io/badge/Code-AGPL--3.0--only-10b981?style=for-the-badge" alt="코드 라이선스 AGPL-3.0-only" /></a>
</p>

<p align="center">
  <sub><a href="https://trendshift.io/repositories/404940">2026년 12월 10~11일 JavaScript 이틀 연속 1위 · 12월 10일 전체 언어 6위</a></sub>
</p>

설정화 한 장을 47개 레이어로 나눴습니다. 카메라를 켜고 고개를 돌리거나 눈을 깜빡이고 웃어 보세요. 어핵짱이 표정과 움직임을 따라 합니다.

**[어핵짱 스튜디오 열기](https://langcore-live2d-studio.togetherconsider.workers.dev/)**　·　**[중국 본토 사이트](https://live2d.misakamikoto.tech/)**　·　[빠른 시작](#start-here)　·　[캐릭터 갤러리](#characters)　·　[커뮤니티 작품](#showcase)

**[QQ 그룹 · 1137322972](https://qm.qq.com/q/y1q9qcWsQa)**　·　**[Discord](https://discord.gg/8xuhXXWG8)**　·　[Bilibili](https://www.bilibili.com/video/BV1vgCez2Ekv/)　·　[X](https://x.com/misakagogogo/status/2130546112713179347)

<p align="center">
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=langcore&amp;mode=demo"><img src="./previews/studio-desktop.webp" alt="데스크톱 Studio · 랑코어 · 캐릭터 선택, 표정 전환 및 메시 보기" width="76.04%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=sori&amp;mode=demo"><img src="./previews/studio-mobile.webp" alt="모바일 Studio · 소리 · 표정 패널" width="21.96%" /></a>
</p>

[데스크톱 GIF](./studio-desktop.gif) · [모바일 GIF](./studio-mobile.gif)

**[어핵짱 소스 ZIP](https://langcore-live2d-studio.togetherconsider.workers.dev/?download=source)**　·　[중국 본토 다운로드](https://live2d.misakamikoto.tech/?download=source)　·　[소재 이용 조건](https://langcore-live2d-studio.togetherconsider.workers.dev/downloads/README.txt)

<p align="center">
<a name="langcore-캐릭터-설정화"></a>
<a href="./langcore-design.jpg"><img src="./previews/langcore-design.webp" width="40.11%" alt="LangCore 캐릭터 설정화"></a>
<a href="https://qm.qq.com/q/y1q9qcWsQa"><img src="./previews/qq-group.webp" alt="QQ · 1137322972" width="19.40%" /></a>
</p>

[**QQ · 1137322972**](https://qm.qq.com/q/y1q9qcWsQa)　오른쪽 QR 코드를 QQ로 스캔하거나 이미지를 눌러 그룹에 참여하세요.

`WebGL2`　`Physics3`　`MediaPipe`　`ARKit 52`

[AGPL-3.0-only](../LICENSE) · [Artwork & credits](./ASSETS_LICENSE.md)

</div>

<a name="studio-preview-desktop--mobile"></a>

## 실행 화면 · 데스크톱과 모바일

데스크톱에서는 왼쪽 위 초상화를 눌러 캐릭터를 고르세요. 윙크를 해 본 뒤 **W** 키를 누르면 와이어프레임을 볼 수 있습니다. 휴대폰에서는 하단의 **표정** 탭에서 입 모양을 바꾸며 결과를 확인하세요.

원본 이미지 · [데스크톱 Studio](./studio-desktop.png)　/　[모바일 Studio](./studio-mobile.png)　/　[스튜디오 전체 화면](./preview.png)

### 고개 돌리기 전후 비교

왼쪽은 기존 모델, 오른쪽은 개선된 모델입니다. 같은 동작에서 먼 쪽 눈의 너비와 코끝, 턱의 위치를 비교해 보세요. [@BEIzzI-awa · `#253`](https://github.com/Misakago/langcore-live2d-studio/pull/253)

<p align="center">
  <a href="./yuhe-head-comparison.webp"><img src="./yuhe-head-comparison.webp" alt="고개 돌리기 전후 비교" width="100%" /></a>
</p>

<details>
<summary>데스크톱 펫 · 커서 추적</summary>

<p align="center">
  <a href="./desktop-pet-preview.png"><img src="./desktop-pet-preview.png" alt="데스크톱 펫 · 클릭 통과 및 비율 유지 크기 조절을 지원하는 Windows 투명 오버레이" width="71.3%" /></a>
  <a href="./desktop-pet.gif"><img src="./previews/desktop-pet.webp" alt="커서 추적 · 마우스 입력 시뮬레이션" width="26.7%" /></a>
</p>

데스크톱 펫 · 클릭 통과 및 비율 유지 크기 조절을 지원하는 Windows 투명 오버레이 · 커서 추적 · 마우스 입력 시뮬레이션

</details>

## 커뮤니티 데모 영상 《IRIS · Silk》

https://github.com/user-attachments/assets/7b9a1ef7-35cb-4ea9-81a6-19f6e0a2acc9

56초 · 영상 제작 [Young-skyyy](https://github.com/Young-skyyy) · 음악 [しゃろう(Sharou)의 〈しゅわしゅわハニーレモン350ml〉](https://opentracks.com/bgm/detail/14621) · [전체 크레딧과 소재 출처](https://github.com/Misakago/langcore-live2d-studio/issues/267#issuecomment-7687360149)

어핵짱이 등장하는 이 영상에서는 카메라 움직임, 시선이 따라가는 속도, 짙은 파란색의 음각 카드 뒷면과 포인트 클라우드를 영상에 맞게 따로 설정했습니다. 얼굴 트래킹 장면은 미리 녹화한 동작 데이터를 재생한 것입니다. 음악은 일부 구간을 잘라 이어 붙이고 페이드인과 페이드아웃을 적용한 뒤, 원래 음높이를 유지한 채 1.0368배속으로 재생했습니다. [음악 이용 조건](https://opentracks.com/help/articles/license/)

<a name="characters"></a>

## 캐릭터 갤러리

이미지를 누르면 Studio에서 해당 캐릭터를 체험할 수 있습니다. Dafeiyu를 표시하려면 개발 서버를 시작하거나 빌드하기 전에 `VITE_SHOW_DAFEIYU=1`을 설정하세요. [작가 및 출처](../public/characters/CREDITS.md) · [CC BY-NC-ND 4.0](./ASSETS_LICENSE.md)

<p align="center">
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=langcore"><img src="./previews/langcore.webp" alt="랑코어" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=dafeiyu"><img src="./previews/dafeiyu.webp" alt="다페이위" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=idunn"><img src="./previews/idunn.webp" alt="이둔" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=xiongmaoren"><img src="./previews/xiongmaoren.webp" alt="판다맨" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=nukoruku"><img src="./previews/nukoruku.webp" alt="누코루쿠" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=lunahsin"><img src="./previews/lunahsin.webp" alt="루나 2 · 여우 코스" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=sori"><img src="./previews/sori.webp" alt="소리" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=lana"><img src="./previews/lana.webp" alt="LanA" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=kuroha"><img src="./previews/kuroha.webp" alt="쿠로하" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=yukishi"><img src="./previews/yukishi.webp" alt="유키시" width="18.8%" /></a>
</p>

<details>
<summary>캐릭터 신청 및 이용 조건</summary>

**상단 캡슐 제출:** [캡슐 신청서](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=05-capsule-slot.yml)에 상세 프로필, 설정화, 원작자의 권리 및 이용 허락 선언을 첨부하세요. 관리자의 승인 후 PR을 열어 주세요. 원작자를 명시하면 캡슐 캐릭터를 비상업적 홍보에 사용할 수 있습니다. 상업 광고 등 영리 목적의 사용에는 원작자의 사전 서면 허가가 필요합니다. [CC BY-NC-ND 4.0](./ASSETS_LICENSE.md)

</details>

## AI 소녀 컬렉션

Studio 상단의 초상화를 누르고 **AI 소녀 컬렉션**을 선택하면 17가지 캐릭터 스타일을 만나 볼 수 있습니다. **표정**에서 눈 깜빡이기, 눈에 별이 반짝이는 놀란 표정, 다양한 입 모양을 시험해 보세요. 특정 캐릭터로 바로 시작하려면 Studio 주소 뒤에 `?char=ai-deepseek`처럼 캐릭터 ID를 붙이세요.

<p align="center">
  <img src="./previews/ai-claude.webp" alt="Claude 소녀" width="15%" />
  <img src="./previews/ai-deepseek.webp" alt="DeepSeek 소녀" width="15%" />
  <img src="./previews/ai-gemini.webp" alt="Gemini 소녀" width="15%" />
  <img src="./previews/ai-gpt.webp" alt="GPT 소녀" width="15%" />
  <img src="./previews/ai-mimo.webp" alt="MiMo 소녀" width="15%" />
  <img src="./previews/ai-llama-cozy.webp" alt="주머니에 손을 넣은 Llama 소녀" width="15%" />
</p>

커뮤니티 작가들이 AI를 의인화해 그린 일러스트로 구성한 컬렉션입니다. 각 작품에는 원작자가 정한 이용 조건이 적용됩니다. [작가와 팩별 라이선스](../public/characters/CREDITS.md#ai-娘合集--ai-girls-collection)와 [원본 이미지 17장 및 오프라인에서 전체 레이어를 복원하는 방법](../artwork/ai-girls/README.md)을 확인하세요.

<a name="quick-start"></a>

<a name="start-here"></a>

## 빠른 시작

1. **캐릭터를 고르세요.** 왼쪽 위 초상화를 눌러 캐릭터를 바꿀 수 있습니다. 캐릭터 카드 아래에 원작자 정보가 표시됩니다. 휴대폰에서는 하단 메뉴로 표정, 얼굴 트래킹, 음성, 파라미터, 레이어, 물리 패널을 여세요. 같은 항목을 한 번 더 누르면 패널이 닫힙니다.
2. **화면을 조정하세요.** 데스크톱에서는 드래그로 이동하고 휠로 확대하거나 축소하세요. 휴대폰에서는 두 손가락으로 이동하거나 확대·축소할 수 있고, **수동** 모드에서는 한 손가락으로도 이동할 수 있습니다. 무대를 두 번 누르거나 `0`을 누르면 화면이 중앙으로 돌아옵니다. `R`로 파라미터를 초기화하고 `Ctrl/⌘ + Z`로 실행을 취소하세요. 상단의 **명령 메뉴**를 누르거나 `⌘K` 또는 `Ctrl+K`를 누르세요. **전체** 또는 **편집**에서 파라미터 이름이나 ID를 검색한 뒤 Enter를 누르면 해당 슬라이더로 이동합니다.
3. **얼굴 트래킹과 음성을 시험해 보세요.** 카메라나 마이크를 처음 켤 때 브라우저에서 사용 권한을 허용하세요. 프라이버시 모드는 카메라 미리보기만 가립니다. 영상이나 음성 수집을 중지하려면 해당 장치를 끄세요. 클라우드 음성 합성(TTS)을 사용하면 선택한 서비스로 텍스트와 API 키가 전송됩니다. 먼저 서비스 주소를 확인하세요.
4. **작업을 저장하세요.** **스냅샷**으로 PNG를 저장하거나 **더보기 → 룩 내보내기**로 나중에 다시 편집할 수 있는 데이터를 저장하세요. 공유 링크는 캐릭터, 시점과 내장 카드 스타일을 복원합니다. 기기에서 불러온 이미지, 음악과 액세서리는 별도로 저장하세요. 홀로 카드는 오프라인 HTML로 내보낼 수 있습니다. SAR 카드는 [내보내기, 게시 및 공유 안내](./SAR_CARD_PUBLISHING.md)를 참고하세요.
5. **의견을 남기세요.** 상단의 **영역 피드백**을 누르고 모델에서 영역을 드래그해 선택한 뒤 의견을 작성하세요. 이미지와 글을 복사하거나 표시한 이미지를 다운로드할 수 있습니다. 의견은 자동으로 전송되지 않습니다.

### 로컬 실행

저장소 루트에서 의존성을 설치하고 개발 서버를 실행하세요.

```bash
pnpm install
pnpm run dev
```

다음 명령으로 상대 경로(`base: './'`)를 사용하는 정적 사이트를 `dist/`에 빌드한 뒤 HTTP 서버에서 제공하세요. 기본 제공 캐릭터와 얼굴 트래킹은 오프라인에서도 사용할 수 있습니다. 온라인 사용자 수를 표시하려면 해당 서비스가 필요합니다. 외부 패키지와 클라우드 음성 합성을 사용하려면 인터넷에 연결해야 합니다.

```bash
pnpm run build
```

Cloudflare Workers Static Assets에 배포하기 전에 계정과 배포 대상을 확인하세요. 로컬에서 배포하려면 Wrangler CLI가 별도로 필요합니다.

직접 사이트를 운영한다면 `production` 환경에 `CLOUDFLARE_API_TOKEN`(Workers Scripts Edit 권한)과 `CLOUDFLARE_ACCOUNT_ID`를 설정하세요. 배포 대상 파일을 `main`에 푸시하거나 **Actions → Deploy Cloudflare Workers → Run workflow**에서 `main`을 선택하면 환경 보호 규칙에 따라 배포됩니다. 자세한 내용은 [배포 문서](./DEPLOYMENT.md)와 [워크플로 파일](../.github/workflows/deploy.yml)을 참고하세요.

## 캐릭터 제작

Nano Banana 3로 설정화 한 장을 47개 레이어로 분리합니다. WebGL2가 메시를 변형하고 MediaPipe가 52개 표정 신호를 로컬에서 추적합니다.

[Agent Skill](../.agents/skills/nb3-live2d-studio/SKILL.md) · [신규 캐릭터 호환 체크리스트](./CHARACTER_COMPATIBILITY_CHECKLIST.ko.md) · [FAQ](./FAQ_REMAKE.md) · [리깅 가이드](./LIVE2D_BEST_PRACTICES.ko.md) · [Head turns](./FACE_TURN.en.md) · [WebGL2](https://github.com/banana-live2d/banana-live2d-player/blob/main/src/engine/webglRenderer.ts) · [Physics3](https://github.com/banana-live2d/banana-live2d-player/blob/main/src/engine/physics.ts)

### [4단계 레이어 분리](../scripts/nb3-batch-split/README.md)

1. 정면 전신 그림을 준비하세요. 정렬된 투명 레이어가 있다면 생성을 건너뛸 수 있습니다.
2. 몸 → 얼굴과 머리카락 병렬 처리 → 눈 순서로 최대 21개 부품과 배경 한 장을 만듭니다. 빈 부품은 건너뜁니다.
3. 첫 단계에서 가려진 부분까지 그려 넣고 얼굴 뒤 머리카락의 색을 목덜미의 어두운 부분에 맞추세요. 먼저 `rear_hair.png`를 확인한 뒤 `compare.jpg`에서 모근, 어깨와 목, 속눈썹을 살펴보세요. 두 눈 사이의 중점을 기준으로 나누므로 캐릭터의 오른눈(`_R`)은 화면 왼쪽입니다. 부품을 교체할 때마다 고개를 돌려 결과를 확인하세요.

**[SAR 카드](./SAR_CARD_PUBLISHING.md)** · 보관함에서 카드 디자인과 효과를 고른 뒤 **사용 중**에서 카드 전체를 저장하세요. 동영상은 MP4로 먼저 내보내며, MP4 인코딩이 불가능하면 VP9을 지원하는 브라우저에서 WebM으로 내보낼 수 있습니다. 계속 편집하거나 공유하려면 `.sarcard.json`을 사용하세요.

<details>
<summary>주요 기능</summary>

- **Nano Banana 3 47파츠 정밀 분해**: 한쪽 눈당 7레이어 젤리 눈동자(스텐실 흰자 마스크, 홍채, 이중 하이라이트, 별빛 눈동자, 상/하 속눈썹, 쌍꺼풀, 미소 감은 눈), 6레이어 AIUEO + VBridger 입 구조, 귀 분리 얼굴 베이스 + 역/정 시차 귀·코, 다층 헤어, 발광 사이버 고양이 귀, 독립 양팔, 플리츠 스커트 및 리본.
- **Zero-SDK WebGL2 2.5D 엔진** ([`banana-live2d-player`](https://github.com/banana-live2d/banana-live2d-player)): 비공개 Cubism SDK 없이 4×4 큐빅 베지어 서피스 FFD, 1D 베지어 패스 변형, 통합 `Body → Neck → Head` 순기구학(목 어긋남 방지), 그리고 애니메이션 특유의 **앞머리 투과 눈썹·속눈썹 및 동적 앞머리 그림자**를 구현했습니다.
- **Physics3 연동 다단 진자 물리** ([`physics.ts`](https://github.com/banana-live2d/banana-live2d-player/blob/main/src/engine/physics.ts)): 앞머리, 2단 옆머리/뒷머리, 바보털, 고양이 귀, 2D 눈동자 젤리, 속눈썹 미세 떨림, 스커트, 리본, 3단 꼬리 및 머리 장식 펜던트를 12개의 연동 진자 체인으로 자연스럽게 구동합니다.
- **100% 로컬 프라이버시 페이스트래킹** ([`faceTracker.ts`](https://github.com/banana-live2d/banana-live2d-player/blob/main/src/engine/faceTracker.ts)): 로컬 번들 MediaPipe Face Landmarker (ARKit 52) + 채널별 One-Euro 적응형 필터 + 마이크 음성 립싱크 + 원본 카메라 화면을 숨기고 랜드마크 포인트만 표시하는 **프라이버시 모드**(기본 활성화) 지원.
- **개별 레이어 미리보기**. 부품의 미리보기를 누르면 50%에서 500%까지 확대·축소하거나 드래그해 이동할 수 있습니다. 투명 영역의 체크무늬 배경을 밝게 또는 어둡게 바꾸고 레이어 한 장씩 PNG로 다운로드할 수 있습니다.
- **투명한 데스크톱 펫**. Windows에서 `pnpm run dev`를 실행하고 상단의 **데스크톱 펫**을 누르면 테두리 없는 투명 창을 맨 위에 띄울 수 있습니다. 기본 제공 캐릭터와 프로젝트 소스에 설치한 캐릭터 팩을 사용할 수 있습니다. ZIP, 폴더, 로컬 아바타 디렉터리 또는 확장 저장소에서 불러온 캐릭터는 현재 Studio에서만 사용할 수 있습니다. 투명한 부분은 클릭이 통과합니다. `Ctrl + 왼쪽 클릭`으로 클릭 통과를 전환하고, 드래그로 이동하거나 휠과 모서리 핸들로 비율을 유지하며 크기를 조절하세요. 오른쪽 클릭이나 시스템 트레이에서 메뉴를 열 수 있습니다. 다른 창에 가려져도 펫의 얼굴 트래킹과 립싱크는 계속 작동합니다.
- **데스크톱과 모바일에서 5개 언어 지원**. Material Design 3와 Apple HIG를 반영한 UI에서 **简体中文 / 繁體中文 / English / 日本語 / 한국어** 및 밝은 테마와 어두운 테마를 선택할 수 있습니다. 모바일에서는 두 손가락으로 화면을 확대·축소하고 이동할 수 있으며, 패널은 화면 아래쪽 절반에 열립니다.
- **재사용 가능한 Agent Skill 포함**: 전체 제작 워크플로우가 [`.agents/skills/nb3-live2d-studio/SKILL.md`](../.agents/skills/nb3-live2d-studio/SKILL.md)에 패키징되어 있어 AI 에이전트가 새 캐릭터에도 그대로 재현할 수 있습니다.

</details>

<details>
<summary>재사용 가능한 Agent Skill (`nb3-live2d-studio`)</summary>

이 저장소에는 실전 검증된 **Agent Skill**([`.agents/skills/nb3-live2d-studio/SKILL.md`](../.agents/skills/nb3-live2d-studio/SKILL.md))이 함께 포함되어 있습니다. Antigravity, Claude Code, Cursor 등 AI 코딩 에이전트가 이 스킬을 로드하면 **원하는 캐릭터 시트 1장**만으로 동일한 Zero-SDK WebGL2 Live2D Studio 파이프라인을 그대로 재현할 수 있습니다.

- **메인 워크플로우**: [`.agents/skills/nb3-live2d-studio/SKILL.md`](../.agents/skills/nb3-live2d-studio/SKILL.md) — 6단계 제작 절차 및 품질 검증 기준.
- **세부 기술 레퍼런스**:
  - [`nb3-batch-split-template.md`](../.agents/skills/nb3-live2d-studio/references/nb3-batch-split-template.md) — 기본 4단계 일괄 분리 워크플로우, 크롭·등록 규칙, 파츠 ID 표 및 알려진 제한 사항.
  - [`nb3-part-decomposition.md`](../.agents/skills/nb3-live2d-studio/references/nb3-part-decomposition.md) — 47파츠 계층 구조, Nano Banana 3 분해 프롬프트 및 `pngjs` 픽셀 정렬 추출.
  - [`webgl2-rig-physics-anime.md`](../.agents/skills/nb3-live2d-studio/references/webgl2-rig-physics-anime.md) — Zero-SDK WebGL2 베지어 FFD, 하드웨어 스텐실 마스크, 목 분리/눈 왜곡 방지 및 앞머리 투과 눈썹·속눈썹.
  - [`studio-ui-tracking-mobile.md`](../.agents/skills/nb3-live2d-studio/references/studio-ui-tracking-mobile.md) — MD3 + Apple HIG 데스크톱/모바일 UI, 로컬 MediaPipe ARKit 52 + One-Euro 필터 및 프라이버시 모드.
  - [`packaging-qa-cloudflare.md`](../.agents/skills/nb3-live2d-studio/references/packaging-qa-cloudflare.md) — Zero-CDN 정적 번들링, Playwright WebGL 시각 QA 및 Cloudflare Workers 배포.

`.agents/skills/nb3-live2d-studio/` 폴더를 프로젝트의 `.agents/skills/`로 복사하면 제작 지침을 재사용할 수 있습니다. 일괄 분리와 rigkit을 사용하려면 Studio 저장소 전체를 내려받고 루트에서 필요한 의존성을 설치한 뒤 명령을 실행하세요.

</details>

## GitHub 확장 패키지 & 플러그인 (`?pkg=owner/repo`)

공개 GitHub 저장소에 캐릭터, 액세서리, 표정, 모션, 배경 테마와 위젯을 올리면 링크 하나로 공유할 수 있습니다. Studio에 PR을 보내거나 별도로 포크해 배포할 필요가 없습니다.

[공식 템플릿 저장소](https://github.com/Misakago/langcore-live2d-package-template)에서 **Use this template**을 눌러 내 저장소를 만드세요. 템플릿의 `langcore.json`(스키마 v1)에는 다음 예시가 들어 있습니다.

1. **캐릭터**(`characters/`). jsDelivr 또는 GitHub Raw에서 47개 레이어를 불러와 메인 캐릭터로 설정하거나 여러 캐릭터가 있는 무대에 추가할 수 있습니다.
2. **액세서리**(`assets/octocat-headband.png`). 512×320 크기의 투명 RGBA 머리띠입니다. 기존 `?accessories=owner/repo` 링크도 지원하며 로컬 PNG를 직접 착용해 볼 수도 있습니다.
3. **선언형 플러그인**(`plugins/cyber-vibes/`). 코드를 작성하지 않고도 표정, 반복 모션 타임라인과 무대 배경 그라데이션을 정의할 수 있습니다.
4. **샌드박스 스크립트**(`plugins/pomodoro-buddy/`). 뽀모도로 타이머 위젯은 `allow-same-origin` 권한 없이 엄격한 CSP(`default-src 'none'`)가 적용된 격리된 `iframe`에서 실행됩니다. 사용자가 **신뢰 및 실행**을 눌러 승인한 뒤에만 허용된 `postMessage` RPC를 통해 캐릭터를 제어할 수 있습니다.

SAR 카드 디자인, 홀로그램 효과와 완성된 카드도 같은 방식으로 공유할 수 있습니다. `langcore.json`의 `sarCards`에 `.sarcard.json` 파일을 등록한 뒤 `?pkg=owner/repo&sar=<카드 파일명>` 링크를 공유하세요. [SAR 카드 게시 안내](./SAR_CARD_PUBLISHING.md)

> 서드파티 GitHub 저장소의 콘텐츠는 각 작성자가 관리하며, 이 프로젝트는 해당 콘텐츠에 책임을 지지 않습니다. 링크를 여는 것만으로는 샌드박스 스크립트가 실행되지 않습니다. 사용자가 권한을 확인하고 명시적으로 승인해야 실행됩니다.

<a name="showcase"></a>

## Community Workshop

표지를 누르면 원작이 열립니다. 아래 목록을 펼치면 제작자와 출처를 볼 수 있습니다. [커뮤니티](https://github.com/Misakago/langcore-live2d-studio/discussions)

<!-- WORKSHOP_GRID_START -->
<p align="center">
  <a href="https://x.com/YoloEster114/status/2130903344223048012"><img src="./workshop/yoloester114.jpg" alt="탕나이와 · @YoloEster114" width="25.05%" /></a>
  <a href="https://x.com/zhu12588768/status/2130926710745079858"><img src="./workshop/zhu12588768.jpg" alt="한 장 리그 · @zhu12588768" width="12.56%" /></a>
  <a href="https://x.com/bei351009016/status/2130868098966380893"><img src="./workshop/bei351009016.jpg" alt="로컬 Qwen · @bei351009016" width="23.00%" /></a>
  <a href="https://www.bilibili.com/video/BV1GNCzzsEnb/"><img src="./workshop/bv1gnczzsenb.jpg" alt="제작 과정 · 叫她小仙女以冬" width="33.38%" /></a>
</p>
<p align="center">
  <a href="https://www.bilibili.com/video/BV19UCEzeEcp/"><img src="./workshop/bv19ucezeecp.jpg" alt="다페이위 · 银河系第三旋臂交通委" width="23.00%" /></a>
  <a href="https://www.bilibili.com/video/BV1JECHzQEjp/"><img src="./workshop/bv1jechzqejp.jpg" alt="쌍둥이자리 · Viderkiher1124" width="23.00%" /></a>
  <a href="https://github.com/Molinzzj/langcore-live2d-studio"><img src="./workshop/molinzzj-sunconure.jpg" alt="썬코뉴어 2K · @Molinzzj" width="24.99%" /></a>
  <a href="https://www.bilibili.com/video/BV193CpzLEaZ/"><img src="./workshop/bv193cpzleaz.jpg" alt="시온 Sion · 刀鸽" width="23.00%" /></a>
</p>
<p align="center">
  <a href="https://www.bilibili.com/video/BV1z7CHzpEe9/"><img src="./workshop/bv1z7chzpee9.jpg" alt="별달 마녀 · 梦凛Estrella" width="28.50%" /></a>
  <a href="https://www.bilibili.com/video/BV1HMCJzDEyG/"><img src="./workshop/bv1hmcjzdeyg.jpg" alt="다페이위 WebGL2 · 奶茶味的香草" width="28.50%" /></a>
  <a href="https://x.com/rascal8023/status/2131203467033403740"><img src="./workshop/rascal8023.jpg" alt="세이라 360° · @rascal8023" width="19.86%" /></a>
  <a href="https://x.com/yukidaruma05329/status/2131211812389757137"><img src="./workshop/yukidaruma05329.jpg" alt="용뿔 수녀 · @yukidaruma05329" width="17.15%" /></a>
</p>
<p align="center">
  <a href="https://www.bilibili.com/video/BV1JJCWzfEQj/"><img src="./workshop/bv1jjcwzfeqj.jpg" alt="손그림 보정 OC · 一只星立" width="40.16%" /></a>
  <a href="https://github.com/cyxc1124/xiaocaomiao-live2d"><img src="./workshop/xiaocaomiao.png" alt="샤오차오먀오 · @cyxc1124" width="28.02%" /></a>
  <a href="https://x.com/ChifungHui/status/2131584288466587936"><img src="./workshop/chifunghui.png" alt="Zankou · @ChifungHui" width="25.82%" /></a>
</p>
<p align="center">
  <a href="https://www.bilibili.com/video/BV1FDyczPEhb/"><img src="./workshop/bv1fdyczpehb.jpg" alt="뱀파이어 세리아 · 87개 레이어 · YOUTH_TH" width="23.50%" /></a>
  <a href="https://www.bilibili.com/video/BV1ZdyczfET5/"><img src="./workshop/bv1zdyczfet5.jpg" alt="참마대성 데몬베인 · 알 아지프 · Kamishiroアリス" width="23.50%" /></a>
  <a href="https://www.bilibili.com/video/BV1n8ywziEYN/"><img src="./workshop/bv1n8ywzieyn.jpg" alt="Live2D 세 가지 형태 전환 · 冥花Lotus" width="23.50%" /></a>
  <a href="https://www.bilibili.com/video/BV1NZCxzrEx7/"><img src="./workshop/bv1nzcxzrex7.jpg" alt="미키 하키미 · Gemini 웹 · 狸猫戴礼帽" width="23.50%" /></a>
</p>
<p align="center">
  <a href="https://github.com/liuzi226308-ai/langcore-live2d-workshop-pack"><img src="./workshop/liuzi226308-ai.jpg" alt="4캐릭터 팩 · @liuzi226308-ai" width="39.20%" /></a>
  <a href="https://github.com/zhuiyingzi/saki-Live2d"><img src="./workshop/saki-wireframe.jpg" alt="아야세 사키 · 48개 레이어 제작기 · @zhuiyingzi" width="24.93%" /></a>
  <a href="https://t.bilibili.com/1280860815074787381"><img src="./workshop/marisa1130-elysia.jpg" alt="엘리시아 · 레이어 42개 · marisa1130" width="15.84%" /></a>
  <a href="https://x.com/SUTIESSSS/status/2131750677089300694"><img src="./workshop/sutiessss-whale.jpg" alt="아기 고래 · 파츠 50개 · @SUTIESSSS" width="14.03%" /></a>
</p>
<p align="center">
  <a href="https://www.bilibili.com/video/BV1RWyAz8ERs/"><img src="./workshop/saki-beach.jpg" alt="아야세 사키 · 한여름 해변 시연 · 小坠的小龙娘" width="30.10%" /></a>
  <a href="https://github.com/Kana2581/kisaki-uniform-live2d"><img src="./workshop/kana2581-kisaki.jpg" alt="키사키 · 교복 (33개 레이어) · @Kana2581" width="17.31%" /></a>
  <a href="https://github.com/zhangsan-feng/shuangxian-live2d"><img src="./workshop/shuangxian.jpg" alt="霜弦 · 은발의 여검사 (59개 레이어) · 流年 (@zhangsan-feng)" width="16.49%" /></a>
  <a href="https://www.bilibili.com/video/BV1mPCyz8EZ3/"><img src="./workshop/bv1mpcyz8ez3.jpg" alt="四时小路 · Live2D 테스트 · Solar1SS" width="30.10%" /></a>
</p>
<p align="center">
  <a href="https://www.bilibili.com/video/BV1eaCyz3ECe/"><img src="./workshop/bv1eacyz3ece.jpg" alt="이둔 · 첫 등장 · 奶块余途" width="32.28%" /></a>
  <a href="https://x.com/qingshiyan/status/2132141546275561938"><img src="./workshop/qingshiyan-x-embed.jpg" alt="仙知의 Live2D 모델 시연 · 仙知 (@qingshiyan)" width="17.05%" /></a>
  <a href="https://x.com/Ruben_Victorey/status/2132115459122319647"><img src="./workshop/ruben-geek-x-embed.jpg" alt="ギーク · 71개 파츠와 수작업 보정 · ゆずඊ (@Ruben_Victorey)" width="17.39%" /></a>
  <a href="https://x.com/sis_feliscatus/status/2132070920554729762"><img src="./workshop/neneko-studio-x-embed.jpg" alt="家猫ねねこ · 모델 업데이트 · 家猫ねねこ (@sis_feliscatus)" width="27.28%" /></a>
</p>
<p align="center">
  <a href="https://x.com/parumezan6/status/2131893469820150244"><img src="./workshop/parumezan-iphone-x-embed.jpg" alt="43개 파츠 · iPhone 얼굴 추적 · パルメザン (@parumezan6)" width="28.27%" /></a>
  <a href="https://github.com/chenxiang256/ayanami-live2d-pkg"><img src="./workshop/chenxiang256-ayanami.png" alt="아야나미 레이 · 트위드 재킷 (39개 레이어) · @chenxiang256" width="22.62%" /></a>
  <a href="https://github.com/vivianhaydon/lily-live2d"><img src="./workshop/vivianhaydon-lily.png" alt="릴리 · 코기 바텐더 (38개 레이어) · @vivianhaydon" width="12.01%" /></a>
  <a href="https://github.com/2217173240/nso-duo-live2d"><img src="./workshop/2217173240-nso-duo.jpg" alt="초텐짱 &amp; 아메 · 이중 형태 (111 / 103개 레이어) · @2217173240" width="31.09%" /></a>
</p>
<p align="center">
  <a href="https://www.bilibili.com/video/BV1fWUFziEGz/"><img src="./workshop/bv1fwufziegz.jpg" alt="별빛 차의 첫 꿈 · 미소노 미카 · -聖園ミカOfficial-" width="27.52%" /></a>
  <a href="https://www.bilibili.com/video/BV12oUPz8Eqv/"><img src="./workshop/bv12oupz8eqv.jpg" alt="징징 · SD 고래 메이드 (48개 레이어) · Hidcote" width="34.94%" /></a>
  <a href="https://www.bilibili.com/video/BV1obUezcEGp/"><img src="./workshop/bv1obuezcegp.jpg" alt="쉬운 Live2D 모델 제작 · GPT 용 소녀 · AlwaysAhhhhh" width="31.54%" /></a>
</p>
<p align="center">
  <a href="https://www.bilibili.com/video/BV1QvUazEEE3/"><img src="./workshop/bv1qvuazeee3.jpg" alt="관련 참고 · Gemini 모델 쇼케이스 · 会飞的萌新6" width="24.10%" /></a>
  <a href="https://www.bilibili.com/video/BV1CeUHzuER3/"><img src="./workshop/bv1ceuhzuer3.jpg" alt="Femme Soule · Live2D 모델 소개 · 蔡蔡泥豪菜" width="24.10%" /></a>
  <a href="https://www.bilibili.com/video/BV1KCUEziEAi/"><img src="./workshop/bv1kcuezieai.jpg" alt="관련 시연 · “그런데 움직이지 않잖아!” · 麻雀旅馆营业中" width="24.10%" /></a>
  <a href="https://github.com/DarkTama/mahiro-live2d-pkg"><img src="./workshop/darktama-mahiro.jpg" alt="마히로 · 35개 파츠 캐릭터 팩 · @DarkTama" width="21.69%" /></a>
</p>
<p align="center">
  <a href="https://github.com/zhouyu-source/Hakimi-live2d"><img src="./workshop/zhouyu-hakimi.jpg" alt="하키미 · Gemini 의인화 · @zhouyu-source" width="18.25%" /></a>
  <a href="https://github.com/Sonata1015/aigirls-live2d-usmodels"><img src="./workshop/sonata1015-us.jpg" alt="AI 소녀 · GPT, Claude, Gemini, Grok · @Sonata1015" width="24.66%" /></a>
  <a href="https://github.com/Sonata1015/aigirls-live2d-cnmodels"><img src="./workshop/sonata1015-cn.jpg" alt="AI 소녀 · DeepSeek, GLM, Kimi, MiniMax, Qwen · @Sonata1015" width="30.82%" /></a>
  <a href="https://www.bilibili.com/video/BV1fb2WzaEyt/"><img src="./workshop/bv1fb2wzaeyt.jpg" alt="AI로 3일 만에 VTuber 아바타 제작 · 很甜很甜的砂糖" width="20.28%" /></a>
</p>

<details>
<summary>작품과 제작자 (46)</summary>

<ol>
  <li><a href="https://x.com/YoloEster114/status/2130903344223048012">탕나이와</a> · @YoloEster114</li>
  <li><a href="https://x.com/zhu12588768/status/2130926710745079858">한 장 리그</a> · @zhu12588768</li>
  <li><a href="https://x.com/bei351009016/status/2130868098966380893">로컬 Qwen</a> · @bei351009016</li>
  <li><a href="https://www.bilibili.com/video/BV1GNCzzsEnb/">제작 과정</a> · 叫她小仙女以冬</li>
  <li><a href="https://www.bilibili.com/video/BV19UCEzeEcp/">다페이위</a> · 银河系第三旋臂交通委</li>
  <li><a href="https://www.bilibili.com/video/BV1JECHzQEjp/">쌍둥이자리</a> · Viderkiher1124</li>
  <li><a href="https://github.com/Molinzzj/langcore-live2d-studio">썬코뉴어 2K</a> · @Molinzzj</li>
  <li><a href="https://www.bilibili.com/video/BV193CpzLEaZ/">시온 Sion</a> · 刀鸽</li>
  <li><a href="https://www.bilibili.com/video/BV1z7CHzpEe9/">별달 마녀</a> · 梦凛Estrella</li>
  <li><a href="https://www.bilibili.com/video/BV1HMCJzDEyG/">다페이위 WebGL2</a> · 奶茶味的香草</li>
  <li><a href="https://x.com/rascal8023/status/2131203467033403740">세이라 360°</a> · @rascal8023</li>
  <li><a href="https://x.com/yukidaruma05329/status/2131211812389757137">용뿔 수녀</a> · @yukidaruma05329</li>
  <li><a href="https://www.bilibili.com/video/BV1JJCWzfEQj/">손그림 보정 OC</a> · 一只星立</li>
  <li><a href="https://github.com/cyxc1124/xiaocaomiao-live2d">샤오차오먀오</a> · @cyxc1124</li>
  <li><a href="https://x.com/ChifungHui/status/2131584288466587936">Zankou</a> · @ChifungHui</li>
  <li><a href="https://www.bilibili.com/video/BV1FDyczPEhb/">뱀파이어 세리아 · 87개 레이어</a> · YOUTH_TH</li>
  <li><a href="https://www.bilibili.com/video/BV1ZdyczfET5/">참마대성 데몬베인 · 알 아지프</a> · Kamishiroアリス</li>
  <li><a href="https://www.bilibili.com/video/BV1n8ywziEYN/">Live2D 세 가지 형태 전환</a> · 冥花Lotus</li>
  <li><a href="https://www.bilibili.com/video/BV1NZCxzrEx7/">미키 하키미 · Gemini 웹</a> · 狸猫戴礼帽</li>
  <li><a href="https://github.com/liuzi226308-ai/langcore-live2d-workshop-pack">4캐릭터 팩</a> · @liuzi226308-ai</li>
  <li><a href="https://github.com/zhuiyingzi/saki-Live2d">아야세 사키 · 48개 레이어 제작기</a> · @zhuiyingzi</li>
  <li><a href="https://t.bilibili.com/1280860815074787381">엘리시아 · 레이어 42개</a> · marisa1130</li>
  <li><a href="https://x.com/SUTIESSSS/status/2131750677089300694">아기 고래 · 파츠 50개</a> · @SUTIESSSS</li>
  <li><a href="https://www.bilibili.com/video/BV1RWyAz8ERs/">아야세 사키 · 한여름 해변 시연</a> · 小坠的小龙娘</li>
  <li><a href="https://github.com/Kana2581/kisaki-uniform-live2d">키사키 · 교복 (33개 레이어)</a> · @Kana2581</li>
  <li><a href="https://github.com/zhangsan-feng/shuangxian-live2d">霜弦 · 은발의 여검사 (59개 레이어)</a> · 流年 (@zhangsan-feng)</li>
  <li><a href="https://www.bilibili.com/video/BV1mPCyz8EZ3/">四时小路 · Live2D 테스트</a> · Solar1SS</li>
  <li><a href="https://www.bilibili.com/video/BV1eaCyz3ECe/">이둔 · 첫 등장</a> · 奶块余途</li>
  <li><a href="https://x.com/qingshiyan/status/2132141546275561938">仙知의 Live2D 모델 시연</a> · 仙知 (@qingshiyan)</li>
  <li><a href="https://x.com/Ruben_Victorey/status/2132115459122319647">ギーク · 71개 파츠와 수작업 보정</a> · ゆずඊ (@Ruben_Victorey)</li>
  <li><a href="https://x.com/sis_feliscatus/status/2132070920554729762">家猫ねねこ · 모델 업데이트</a> · 家猫ねねこ (@sis_feliscatus)</li>
  <li><a href="https://x.com/parumezan6/status/2131893469820150244">43개 파츠 · iPhone 얼굴 추적</a> · パルメザン (@parumezan6)</li>
  <li><a href="https://github.com/chenxiang256/ayanami-live2d-pkg">아야나미 레이 · 트위드 재킷 (39개 레이어)</a> · @chenxiang256</li>
  <li><a href="https://github.com/vivianhaydon/lily-live2d">릴리 · 코기 바텐더 (38개 레이어)</a> · @vivianhaydon</li>
  <li><a href="https://github.com/2217173240/nso-duo-live2d">초텐짱 &amp; 아메 · 이중 형태 (111 / 103개 레이어)</a> · @2217173240</li>
  <li><a href="https://www.bilibili.com/video/BV1fWUFziEGz/">별빛 차의 첫 꿈 · 미소노 미카</a> · -聖園ミカOfficial-</li>
  <li><a href="https://www.bilibili.com/video/BV12oUPz8Eqv/">징징 · SD 고래 메이드 (48개 레이어)</a> · Hidcote</li>
  <li><a href="https://www.bilibili.com/video/BV1obUezcEGp/">쉬운 Live2D 모델 제작 · GPT 용 소녀</a> · AlwaysAhhhhh</li>
  <li><a href="https://www.bilibili.com/video/BV1QvUazEEE3/">관련 참고 · Gemini 모델 쇼케이스</a> · 会飞的萌新6</li>
  <li><a href="https://www.bilibili.com/video/BV1CeUHzuER3/">Femme Soule · Live2D 모델 소개</a> · 蔡蔡泥豪菜</li>
  <li><a href="https://www.bilibili.com/video/BV1KCUEziEAi/">관련 시연 · “그런데 움직이지 않잖아!”</a> · 麻雀旅馆营业中</li>
  <li><a href="https://github.com/DarkTama/mahiro-live2d-pkg">마히로 · 35개 파츠 캐릭터 팩</a> · @DarkTama</li>
  <li><a href="https://github.com/zhouyu-source/Hakimi-live2d">하키미 · Gemini 의인화</a> · @zhouyu-source</li>
  <li><a href="https://github.com/Sonata1015/aigirls-live2d-usmodels">AI 소녀 · GPT, Claude, Gemini, Grok</a> · @Sonata1015</li>
  <li><a href="https://github.com/Sonata1015/aigirls-live2d-cnmodels">AI 소녀 · DeepSeek, GLM, Kimi, MiniMax, Qwen</a> · @Sonata1015</li>
  <li><a href="https://www.bilibili.com/video/BV1fb2WzaEyt/">AI로 3일 만에 VTuber 아바타 제작</a> · 很甜很甜的砂糖</li>
</ol>
</details>
<!-- WORKSHOP_GRID_END -->

<details>
<summary>작품 공유 방법</summary>


**Agent:** 사용자가 완성된 캐릭터를 마음에 들어 하면, 이 스레드에 붙일 글(이름, 사용한 모델, 링크, 공유 가능한 이미지 한 장)을 제안할 수 있습니다. 제안입니다. 게시 요청이 있을 때만 올립니다. 실패한 경우에는 [캐릭터 리메이크 이슈](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=04-character-remake.yml)를 안내할 수 있습니다.

</details>

## 관련 링크

[LivLiv Player](https://github.com/livliv-dev/player)의 `@livliv-dev/player/import`는 `rig.json`을 독립적으로 구현한 파서로 읽습니다(Apache-2.0). 직접 만든 캐릭터를 [온라인 가져오기 페이지](https://livliv-dev.github.io/player/example/import.html)에서 열어 보세요.

## 주요 기여자와 커뮤니티

엔진과 제작 도구, 문서를 함께 개선해 주신 분들께 감사드립니다.

- [@78percent](https://github.com/78percent) · 투명 데스크톱 펫과 Document PiP 미니 무대 (`#37`, `#58`)
- [@r-earth-or](https://github.com/r-earth-or) · 네이티브 RGBA 레이어 분리와 가슴 부분의 메시 물리 (`#57`, `#65`)
- [@monologue1555](https://github.com/monologue1555) · 자이로스코프와 중력 센서 연동 모드 (`#67`)
- [@BEIzzI-awa](https://github.com/BEIzzI-awa) · 영역을 지정하는 AI 피드백과 커서 중심 확대·축소 (`#74`)
- [@5tarry67](https://github.com/5tarry67) · 독립된 동공 레이어 렌더링 (`#75`)
- [@2217173240](https://github.com/2217173240) · 다페이위 55레이어 독립 캐릭터 팩 제작 및 프로토콜 호환 작업 (`#28`, `#29`, `#30`, `#52`)
- [@Molinzzj](https://github.com/Molinzzj) · Windows 경로 호환성 수정과 샤오타이양 2K 정밀 모델 (`#62`)
- [@HankGrimm](https://github.com/HankGrimm) · 한국어 기여 가이드 (`#76`)

### 감사의 글

<p>
  <a href="https://openai.com/form/codex-for-oss/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./openai-wordmark-white.svg" />
      <source media="(prefers-color-scheme: light)" srcset="./openai-wordmark-black.svg" />
      <img src="./openai-wordmark-black.svg" alt="OpenAI" width="160" />
    </picture>
  </a>
</p>
<!-- Unmodified OpenAI brand assets: https://openai.com/brand/ (https://cdn.openai.com/brand/openai-logos.zip). OpenAI marks are not covered by this project's license. -->

이 프로젝트의 메인테이너 및 핵심 기여자인 [@Misakago](https://github.com/Misakago), [@2217173240](https://github.com/2217173240), [@BEIzzI-awa](https://github.com/BEIzzI-awa) 님이 모두 OpenAI의 [Codex for Open Source](https://openai.com/form/codex-for-oss/) 프로그램에 선정되었습니다. 오픈 소스 유지보수 활동을 지원해 주신 OpenAI에 감사드립니다.

## 기여 방법

**먼저 이슈를 열고 관리자의 확인을 받은 뒤 PR을 보내세요.** PR 본문에 `Fixes #N` 또는 `Closes #N`으로 해당 이슈를 연결하지 않으면 CI 검사를 통과할 수 없습니다. [한국어 기여 가이드](../.github/CONTRIBUTING.md#한국어)를 참고하세요.

## 라이선스

[직접 만든 모델, 전체 내보내기 ZIP, 플레이어 및 온라인 서비스에 관한 안내](./ASSETS_LICENSE.md#original-characters)에서 배포 범위와 이용 조건을 확인하세요.

- **소스 코드**(`src/`, `scripts/`, `.agents/` 및 프로젝트 설정)에는 [GNU AGPL-3.0](../LICENSE)이 적용됩니다. 빌드 결과물을 배포할 때는 라이선스에 따라 해당 소스 코드를 제공해야 합니다. 수정한 버전을 네트워크로 제공할 때는 원격으로 이용하는 사용자가 그 버전의 전체 대응 소스 코드를 무료로 받을 수 있는 방법을 눈에 잘 띄게 표시해야 합니다.
- **캐릭터 일러스트, 레이어로 분리한 모델 및 시연 자료**에는 기본적으로 [CC BY-NC-ND 4.0](./ASSETS_LICENSE.md)이 적용됩니다. AI 소녀 컬렉션의 미술 자료에는 각 캐릭터 폴더의 [LICENSE.md](../public/characters/CREDITS.md#ai-娘合集--ai-girls-collection)에 명시된 개별 조건이 적용됩니다.
- **MediaPipe 자료**(`public/mediapipe/`)에는 원 프로젝트의 Apache-2.0 라이선스가 적용됩니다.
- **상표**. 이 프로젝트는 독립 오픈소스 프로젝트이며 Live2D Inc.와 관련이 없습니다. Live2D 및 Cubism은 Live2D Inc.의 등록 상표입니다.
