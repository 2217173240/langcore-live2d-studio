<div align="center">

<p>
  <a href="../README.md">English</a> ·
  <a href="./README.zh-CN.md">简体中文</a> ·
  <a href="./README.ja.md">日本語</a> ·
  <strong>한국어</strong>
</p>

# LangCore Live2D Studio

<p>
  <a href="https://deepmind.google/models/nano-banana/nano-banana-3/">
    <img src="./nano-banana.svg" alt="Nano Banana 3" width="64" height="64" />
  </a>
</p>

<p>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev"><img src="https://img.shields.io/badge/Live%20Demo-바로%20체험하기-2557D6?style=for-the-badge&logo=cloudflare&logoColor=white" alt="Live Demo" /></a>
  <a href="https://github.com/Misakago/langcore-live2d-studio/stargazers"><img src="https://img.shields.io/github/stars/Misakago/langcore-live2d-studio?style=for-the-badge&color=f59e0b" alt="GitHub Stars" /></a>
  <a href="https://github.com/Misakago/langcore-live2d-studio/subscription"><img src="https://img.shields.io/github/watchers/Misakago/langcore-live2d-studio?style=for-the-badge&color=64748b" alt="Watch" /></a>
  <a href="https://github.com/Misakago/langcore-live2d-studio/issues"><img src="https://img.shields.io/github/issues/Misakago/langcore-live2d-studio?style=for-the-badge" alt="Issues" /></a>
  <a href="https://github.com/Misakago/langcore-live2d-studio/discussions/49"><img src="https://img.shields.io/badge/Workshop-Community%20remakes-ea580c?style=for-the-badge" alt="Workshop" /></a>
  <a href="https://github.com/Misakago/langcore-live2d-studio/discussions"><img src="https://img.shields.io/badge/Discussions-참여하기-6366f1?style=for-the-badge&logo=github&logoColor=white" alt="Discussions" /></a>
  <a href="../.github/CONTRIBUTING.md"><img src="https://img.shields.io/badge/Contributing-Issue%20then%20PR-0e8a16?style=for-the-badge" alt="Contributing" /></a>
  <a href="../LICENSE"><img src="https://img.shields.io/badge/Code-AGPL--3.0-10b981?style=for-the-badge" alt="AGPL-3.0 License" /></a>
  <a href="./ASSETS_LICENSE.md"><img src="https://img.shields.io/badge/Assets-CC%20BY--NC--ND%204.0-f59e0b?style=for-the-badge" alt="Assets CC BY-NC-ND 4.0" /></a>
  <a href="../.agents/skills/nb3-live2d-studio/SKILL.md"><img src="https://img.shields.io/badge/Agent%20Skill-포함-7c3aed?style=for-the-badge" alt="Agent Skill" /></a>
  <a href="https://www.bilibili.com/video/BV1vgCez2Ekv/"><img src="https://img.shields.io/badge/Bilibili-데모-00A1D6?style=for-the-badge&logo=bilibili&logoColor=white" alt="Bilibili Demo" /></a>
  <a href="https://x.com/misakagogogo/status/2130546112713179347"><img src="https://img.shields.io/badge/X-소개-111827?style=for-the-badge&logo=x&logoColor=white" alt="X Showcase" /></a>
  <a href="https://qm.qq.com/q/y1q9qcWsQa"><img src="https://img.shields.io/badge/QQ%E7%BE%A4-1137322972-12B7F5?style=for-the-badge" alt="QQ group 1137322972" /></a>
  <a href="https://discord.gg/8xuhXXWG8"><img src="https://img.shields.io/badge/Discord-Join-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Discord" /></a>
</p>

<p>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev">
    <img src="./demo-preview.gif" alt="LangCore Live2D Studio 데모 — Physics3 및 ARKit 52 페이스트래킹" width="100%" />
  </a>
</p>

</div>

**Nano Banana 3** 기반 정밀 레이어 분해와 공식 SDK 없는 자체 **WebGL2** 엔진으로 구현된 브라우저 네이티브 Live2D 스튜디오입니다. 단 한 장의 캐릭터 시트를 **47개의 픽셀 정렬 RGBA 파츠**로 분해하고, Physics3 다단 진자 물리 및 로컬 MediaPipe ARKit 52 실시간 페이스트래킹을 제공합니다.

- **라이브 데모 (데스크톱 & 모바일)**: https://langcore-live2d-studio.togetherconsider.workers.dev
- **Bilibili 데모 영상**: https://www.bilibili.com/video/BV1vgCez2Ekv/
- **X (Twitter) 소개 게시물**: https://x.com/misakagogogo/status/2130546112713179347
- **QQ 그룹**: [langcore-live2d-studio交流群](https://qm.qq.com/q/y1q9qcWsQa) (1137322972)
- **Discord**: https://discord.gg/8xuhXXWG8
- **LangCore Tech (어핵과기) / Noumi 소개**: **어핵과기(LangCore Tech)** 마스코트 캐릭터를 기반으로 제작되었습니다. AI 제품 생태계는 [langcore.cn](https://langcore.cn/?s=misaka) (중국) 또는 [noumi.ai](https://noumi.ai/?s=misaka) (글로벌)에서 확인하실 수 있습니다.

<p align="center">
  <a href="https://mp.weixin.qq.com/s/B-A4C9KAOdot0ZRJD1IBAA"><img src="./wechat-feature.jpg" alt="어핵과기 공식 위챗 인터뷰" width="64%" /></a>
  <a href="https://qm.qq.com/q/y1q9qcWsQa"><img src="./qq-group.png" alt="QQ 그룹 langcore-live2d-studio交流群 QR 코드, 1137322972" width="33%" /></a>
</p>

---

## 캐릭터 갤러리

이미지를 누르면 Studio에서 해당 캐릭터를 체험할 수 있습니다. [작가 및 출처](../public/characters/CREDITS.md) · [CC BY-NC-ND 4.0](./ASSETS_LICENSE.md)

<table>
  <tr>
    <td width="25%" align="center"><a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=langcore"><img src="./capsules/langcore.gif" alt="랑코어" width="100%" /><br/>랑코어</a></td>
    <td width="25%" align="center"><a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=dafeiyu"><img src="./capsules/dafeiyu.gif" alt="다페이위" width="100%" /><br/>다페이위</a></td>
    <td width="25%" align="center"><a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=idunn"><img src="./capsules/idunn.gif" alt="이둔" width="100%" /><br/>이둔</a></td>
    <td width="25%" align="center"><a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=xiongmaoren"><img src="./capsules/xiongmaoren.gif" alt="판다맨" width="100%" /><br/>판다맨</a></td>
  </tr>
  <tr>
    <td width="25%" align="center"><a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=nukoruku"><img src="./capsules/nukoruku.gif" alt="누코루쿠" width="100%" /><br/>누코루쿠</a></td>
    <td width="25%" align="center"><a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=lunahsin"><img src="./capsules/lunahsin.gif" alt="루나 2 · 여우 코스" width="100%" /><br/>루나 2 · 여우 코스</a></td>
    <td width="25%" align="center"><a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=murasame"><img src="./capsules/murasame.gif" alt="무라사메" width="100%" /><br/>무라사메</a></td>
    <td width="25%" align="center"><a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=sori"><img src="./capsules/sori.gif" alt="소리" width="100%" /><br/>소리</a></td>
  </tr>
  <tr>
    <td width="25%" align="center"><a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=lana"><img src="./capsules/lana.gif" alt="LanA" width="100%" /><br/>LanA</a></td>
    <td width="25%" align="center"><a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=kuroha"><img src="./capsules/kuroha.gif" alt="쿠로하" width="100%" /><br/>쿠로하</a></td>
    <td width="25%" align="center"><a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=yukishi"><img src="./capsules/yukishi.gif" alt="유키시" width="100%" /><br/>유키시</a></td>
    <td width="25%" align="center" valign="middle"><a href="https://github.com/Misakago/langcore-live2d-studio/issues/new?template=05-capsule-slot.yml">＋ 캐릭터 신청</a></td>
  </tr>
</table>

---

## Community Workshop

이 저장소로 만든 캐릭터. 출처와 감사는 **[创意工坊](https://github.com/Misakago/langcore-live2d-studio/discussions/49)**.

**작품 제출:** 영상이나 이미지를 빌리빌리 또는 X에 올리고, [빌리빌리 댓글](https://www.bilibili.com/video/BV1vgCez2Ekv/) 또는 [X 댓글](https://x.com/misakagogogo/status/2130546112713179347)에서 작성자를 @ 하세요. **공방 전시장은 선착순.**

**상단 캡슐 제출:** [캡슐 신청서](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=05-capsule-slot.yml)에 상세 프로필, 설정화, 원작자의 권리 및 이용 허락 선언을 첨부하세요. 관리자의 승인 후 PR을 열어 주세요. 원작자를 명시하면 캡슐 캐릭터를 비상업적 홍보에 사용할 수 있습니다. 상업 광고 등 영리 목적의 사용에는 원작자의 사전 서면 허가가 필요합니다. [CC BY-NC-ND 4.0](./ASSETS_LICENSE.md)

**Agent:** 사용자가 완성된 캐릭터를 마음에 들어 하면, 이 스레드에 붙일 글(이름, 사용한 모델, 링크, 공유 가능한 이미지 한 장)을 제안할 수 있습니다. 제안입니다. 게시 요청이 있을 때만 올립니다. 실패한 경우에는 [캐릭터 리메이크 이슈](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=04-character-remake.yml)를 안내할 수 있습니다.

<!-- WORKSHOP_GRID_START -->
<table>
  <tr>
    <td width="20%" align="center">
      <a href="https://x.com/YoloEster114/status/2130903344223048012"><img src="./workshop/yoloester114.jpg" alt="탕나이와 by @YoloEster114" width="100%" /></a><br/>
      <sub><a href="https://x.com/YoloEster114/status/2130903344223048012">@YoloEster114</a></sub>
    </td>
    <td width="20%" align="center">
      <a href="https://x.com/zhu12588768/status/2130926710745079858"><img src="./workshop/zhu12588768.jpg" alt="한 장 리그 by @zhu12588768" width="100%" /></a><br/>
      <sub><a href="https://x.com/zhu12588768/status/2130926710745079858">@zhu12588768</a></sub>
    </td>
    <td width="20%" align="center">
      <a href="https://x.com/bei351009016/status/2130868098966380893"><img src="./workshop/bei351009016.jpg" alt="로컬 Qwen by @bei351009016" width="100%" /></a><br/>
      <sub><a href="https://x.com/bei351009016/status/2130868098966380893">@bei351009016</a></sub>
    </td>
    <td width="20%" align="center">
      <a href="https://www.bilibili.com/video/BV1GNCzzsEnb/"><img src="./workshop/bv1gnczzsenb.jpg" alt="제작 과정 by BV1GNCzzsEnb" width="100%" /></a><br/>
      <sub><a href="https://www.bilibili.com/video/BV1GNCzzsEnb/">BV1GNCzzsEnb</a></sub>
    </td>
    <td width="20%" align="center">
      <a href="https://www.bilibili.com/video/BV19UCEzeEcp/"><img src="./workshop/bv19ucezeecp.jpg" alt="다페이위 by 银河系第三旋臂交通委" width="100%" /></a><br/>
      <sub><a href="https://www.bilibili.com/video/BV19UCEzeEcp/">银河系第三旋臂交通委</a></sub>
    </td>
  </tr>
  <tr>
    <td width="20%" align="center">
      <a href="https://www.bilibili.com/video/BV1JECHzQEjp/"><img src="./workshop/bv1jechzqejp.jpg" alt="쌍둥이자리 by Viderkiher1124" width="100%" /></a><br/>
      <sub><a href="https://www.bilibili.com/video/BV1JECHzQEjp/">Viderkiher1124</a></sub>
    </td>
    <td width="20%" align="center">
      <a href="https://www.bilibili.com/video/BV193CpzLEaZ/"><img src="./workshop/bv193cpzleaz.jpg" alt="시온 Sion by 刀鸽" width="100%" /></a><br/>
      <sub><a href="https://www.bilibili.com/video/BV193CpzLEaZ/">刀鸽</a></sub>
    </td>
    <td width="20%" align="center">
      <a href="https://www.bilibili.com/video/BV1z7CHzpEe9/"><img src="./workshop/bv1z7chzpee9.jpg" alt="별달 마녀 by 梦凛Estrella" width="100%" /></a><br/>
      <sub><a href="https://www.bilibili.com/video/BV1z7CHzpEe9/">梦凛Estrella</a></sub>
    </td>
    <td width="20%" align="center">
      <a href="https://www.bilibili.com/video/BV1HMCJzDEyG/"><img src="./workshop/bv1hmcjzdeyg.jpg" alt="다페이위 WebGL2 by 奶茶味的香草" width="100%" /></a><br/>
      <sub><a href="https://www.bilibili.com/video/BV1HMCJzDEyG/">奶茶味的香草</a></sub>
    </td>
    <td width="20%" align="center">
      <a href="https://github.com/Molinzzj/langcore-live2d-studio"><img src="./workshop/molinzzj-sunconure.jpg" alt="썬코뉴어 2K by @Molinzzj" width="100%" /></a><br/>
      <sub><a href="https://github.com/Molinzzj/langcore-live2d-studio">@Molinzzj</a></sub>
    </td>
  </tr>
  <tr>
    <td width="20%" align="center">
      <a href="https://x.com/rascal8023/status/2131203467033403740"><img src="./workshop/rascal8023.jpg" alt="세이라 360° by @rascal8023" width="100%" /></a><br/>
      <sub><a href="https://x.com/rascal8023/status/2131203467033403740">@rascal8023</a></sub>
    </td>
    <td width="20%" align="center">
      <a href="https://x.com/yukidaruma05329/status/2131211812389757137"><img src="./workshop/yukidaruma05329.jpg" alt="용뿔 수녀 by @yukidaruma05329" width="100%" /></a><br/>
      <sub><a href="https://x.com/yukidaruma05329/status/2131211812389757137">@yukidaruma05329</a></sub>
    </td>
    <td width="20%" align="center">
      <a href="https://www.bilibili.com/video/BV1JJCWzfEQj/"><img src="./workshop/bv1jjcwzfeqj.jpg" alt="손그림 보정 OC by 一只星立" width="100%" /></a><br/>
      <sub><a href="https://www.bilibili.com/video/BV1JJCWzfEQj/">一只星立</a></sub>
    </td>
    <td width="20%" align="center">
      <a href="https://github.com/cyxc1124/xiaocaomiao-live2d"><img src="./workshop/xiaocaomiao.png" alt="샤오차오먀오 by @cyxc1124" width="100%" /></a><br/>
      <sub><a href="https://github.com/cyxc1124/xiaocaomiao-live2d">@cyxc1124</a></sub>
    </td>
  </tr>
</table>
<!-- WORKSHOP_GRID_END -->

---

## GitHub 확장 패키지 & 플러그인 (`?pkg=owner/repo`)

공개 GitHub 저장소에서 **풀 Live2D 캐릭터, 커스텀 액세서리, 선언형 플러그인, 샌드박스 위젯 플러그인**을 100% 클라이언트 측에서 바로 불러올 수 있습니다:

- **공식 3-in-1 템플릿 저장소**: **[Misakago/langcore-live2d-package-template](https://github.com/Misakago/langcore-live2d-package-template)**
- **온라인 데모**: https://langcore-live2d-studio.togetherconsider.workers.dev/?pkg=Misakago/langcore-live2d-package-template

> 서드파티 GitHub 저장소 콘텐츠는 각 작성자가 관리하며, 본 프로젝트는 책임을 지지 않습니다. 샌드박스 스크립트 플러그인은 사용자의 명시적 승인 후에만 실행됩니다.

---

## Studio 미리보기 (데스크톱 및 모바일)

<table>
  <tr>
    <td width="77%" align="center" valign="top">
      <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=langcore&amp;mode=demo"><img src="./studio-desktop.gif" alt="데스크톱 Studio · 랑코어 · 캐릭터 선택, 표정 전환 및 메시 보기" width="100%" /></a><br/>
      <strong>데스크톱 Studio</strong><br/>
      <sub>랑코어 · 캐릭터 선택, 표정 전환 및 메시 보기 · <a href="./studio-desktop.png">원본 보기</a></sub>
    </td>
    <td width="23%" align="center" valign="top">
      <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=sori&amp;mode=demo"><img src="./studio-mobile.gif" alt="모바일 Studio · 소리 · 표정 패널" width="100%" /></a><br/>
      <strong>모바일 Studio</strong><br/>
      <sub>소리 · 표정 패널 · <a href="./studio-mobile.png">원본 보기</a></sub>
    </td>
  </tr>
  <tr>
    <td width="77%" align="center" valign="top">
      <a href="./desktop-pet-preview.png"><img src="./desktop-pet-preview.png" alt="데스크톱 펫 · 클릭 통과 및 비율 유지 크기 조절을 지원하는 Windows 투명 오버레이" width="100%" /></a><br/>
      <strong>데스크톱 펫</strong><br/>
      <sub>클릭 통과 및 비율 유지 크기 조절을 지원하는 Windows 투명 오버레이</sub>
    </td>
    <td width="23%" align="center" valign="top">
      <a href="./desktop-pet.gif"><img src="./desktop-pet.gif" alt="커서 추적 · 마우스 입력 시뮬레이션" width="100%" /></a><br/>
      <strong>커서 추적</strong><br/>
      <sub>마우스 입력 시뮬레이션</sub>
    </td>
  </tr>
</table>

---

## 주요 기능

- **Nano Banana 3 47파츠 정밀 분해**: 한쪽 눈당 7레이어 젤리 눈동자(스텐실 흰자 마스크, 홍채, 이중 하이라이트, 별빛 눈동자, 상/하 속눈썹, 쌍꺼풀, 미소 감은 눈), 6레이어 AIUEO + VBridger 입 구조, 귀 분리 얼굴 베이스 + 역/정 시차 귀·코, 다층 헤어, 발광 사이버 고양이 귀, 독립 양팔, 플리츠 스커트 및 리본.
- **Zero-SDK WebGL2 2.5D 엔진** (`src/engine/`): 비공개 Cubism SDK 없이 4×4 큐빅 베지어 서피스 FFD, 1D 베지어 패스 변형, 통합 `Body → Neck → Head` 순기구학(목 어긋남 방지), 그리고 애니메이션 특유의 **앞머리 투과 눈썹·속눈썹 및 동적 앞머리 그림자**를 구현했습니다.
- **Physics3 연동 다단 진자 물리** (`src/engine/physics.ts`): 앞머리, 3단 옆머리/뒷머리, 바보털, 고양이 귀, 2D 눈동자 젤리, 속눈썹 미세 떨림, 스커트 및 리본을 10개의 연동 진자 체인으로 자연스럽게 구동합니다.
- **100% 로컬 프라이버시 페이스트래킹** (`src/engine/faceTracker.ts`): 로컬 번들 MediaPipe Face Landmarker (ARKit 52) + 채널별 One-Euro 적응형 필터 + 마이크 음성 립싱크 + 원본 카메라 화면을 숨기고 랜드마크 포인트만 표시하는 **프라이버시 모드**(기본 활성화) 지원.
- **데스크톱 & 모바일 반응형 + 5개 언어 UI**: Material Design 3 + Apple HIG 글래스모피즘 UI, **简体中文 / 繁體中文 / English / 日本語 / 한국어** 전환, 라이트/다크 테마, 모바일 멀티터치 핀치 줌/팬/시선 추적 지원.
- **재사용 가능한 Agent Skill 포함**: 전체 제작 워크플로우가 [`.agents/skills/nb3-live2d-studio/SKILL.md`](../.agents/skills/nb3-live2d-studio/SKILL.md)에 패키징되어 있어 AI 에이전트가 새 캐릭터에도 그대로 재현할 수 있습니다.

---

## 재사용 가능한 Agent Skill (`nb3-live2d-studio`)

이 저장소에는 실전 검증된 **Agent Skill**([`.agents/skills/nb3-live2d-studio/SKILL.md`](../.agents/skills/nb3-live2d-studio/SKILL.md))이 함께 포함되어 있습니다. Antigravity, Claude Code, Cursor 등 AI 코딩 에이전트가 이 스킬을 로드하면 **원하는 캐릭터 시트 1장**만으로 동일한 Zero-SDK WebGL2 Live2D Studio 파이프라인을 그대로 재현할 수 있습니다.

- **메인 워크플로우**: [`.agents/skills/nb3-live2d-studio/SKILL.md`](../.agents/skills/nb3-live2d-studio/SKILL.md) — 6단계 제작 절차 및 품질 검증 기준.
- **세부 기술 레퍼런스**:
  - [`nb3-part-decomposition.md`](../.agents/skills/nb3-live2d-studio/references/nb3-part-decomposition.md) — 47파츠 계층 구조, Nano Banana 3 분해 프롬프트 및 `pngjs` 픽셀 정렬 추출.
  - [`webgl2-rig-physics-anime.md`](../.agents/skills/nb3-live2d-studio/references/webgl2-rig-physics-anime.md) — Zero-SDK WebGL2 베지어 FFD, 하드웨어 스텐실 마스크, 목 분리/눈 왜곡 방지 및 앞머리 투과 눈썹·속눈썹.
  - [`studio-ui-tracking-mobile.md`](../.agents/skills/nb3-live2d-studio/references/studio-ui-tracking-mobile.md) — MD3 + Apple HIG 데스크톱/모바일 UI, 로컬 MediaPipe ARKit 52 + One-Euro 필터 및 프라이버시 모드.
  - [`packaging-qa-cloudflare.md`](../.agents/skills/nb3-live2d-studio/references/packaging-qa-cloudflare.md) — Zero-CDN 정적 번들링, Playwright WebGL 시각 QA 및 Cloudflare Workers 배포.

**사용 방법**: `.agents/skills/nb3-live2d-studio/` 폴더를 내 프로젝트의 `.agents/skills/`(또는 전역 `~/.gemini/config/skills/`)로 복사한 뒤, 에이전트에게 캐릭터 설정화를 전달하며 `nb3-live2d-studio` 스킬을 따라 제작해 달라고 요청하세요.

---

## 빠른 시작

```bash
npm install
npm run dev
```

외부 CDN 의존성 없는 완전 독립 정적 번들 빌드:

```bash
npm run build
```

Cloudflare Workers Static Assets 배포:

```bash
npm run deploy
```

GitHub **Release** 게시 시 `.github/workflows/deploy.yml`이 자동 배포한다. Secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`.

---

## 관련 링크

- **어핵과기 (LangCore Tech 공식 사이트)**: https://langcore.cn/?s=misaka
- **어핵과기 공식 WeChat 인터뷰 기사**: https://mp.weixin.qq.com/s/B-A4C9KAOdot0ZRJD1IBAA
- **Noumi (글로벌)**: https://noumi.ai/?s=misaka
- **라이브 스튜디오**: https://langcore-live2d-studio.togetherconsider.workers.dev
- **Discussions**: https://github.com/Misakago/langcore-live2d-studio/discussions
- **Issues** (PR 전에 Issue 필수): https://github.com/Misakago/langcore-live2d-studio/issues
- **Bilibili**: https://www.bilibili.com/video/BV1vgCez2Ekv/
- **X (Twitter)**: https://x.com/misakagogogo/status/2130546112713179347
- **QQ 그룹**: [langcore-live2d-studio交流群](https://qm.qq.com/q/y1q9qcWsQa) (1137322972)
- **Discord**: https://discord.gg/8xuhXXWG8
- **Contributing**: [CONTRIBUTING.md](../.github/CONTRIBUTING.md) — `Fixes #N` 없는 PR은 CI에서 실패합니다.

---

## Studio UI — 우연이 아님

이 저장소 Studio의 정보 구조·인터랙션·카피는 LangCore 원작입니다. 기준 UI: [라이브 스튜디오](https://langcore-live2d-studio.togetherconsider.workers.dev). 영문 카피: `Double-click slider to reset`.

<table>
<tr>
<th>이 프로젝트</th>
<th><a href="https://github.com/lobehub/lobehub-live2d-studio">LobeHub</a></th>
</tr>
<tr>
<td><img src="./studio-desktop.png" alt="LangCore Live2D Studio 원본 UI" /></td>
<td><img src="./compare-studio-lobehub.jpg" alt="lobehub/lobehub-live2d-studio" /></td>
</tr>
<tr>
<th>PixTV (상용)</th>
<th>Mixel (상용)</th>
</tr>
<tr>
<td><img src="./compare-studio-pixtv.jpg" alt="PixTV 상용 페이지" /></td>
<td><img src="./compare-studio-mixel.jpg" alt="Mixel 상용 페이지" /></td>
</tr>
</table>

[lobehub/lobehub-live2d-studio](https://github.com/lobehub/lobehub-live2d-studio)가 어두운 3단(파라미터 / 레이어 / 물리, 双击滑块可重置). README / `NOTICE.md`는 이 저장소를 “라이선스 파일이 없으니 코드를 복사하지 않았다”고 적는다. 사실이 아니다. 코드는 [AGPL-3.0](../LICENSE), 에셋은 [CC BY-NC-ND 4.0](./ASSETS_LICENSE.md). 그 문장을 고쳐 달라([issue #1](https://github.com/lobehub/lobehub-live2d-studio/issues/1)).

[PixTV — AI Live 2D](https://www.pixtv.ai/ai-live-2d)는 **Pricing** 상용. 3단 레이아웃, 표정 칩, Parameters / Layers / Physics, **「Double-click a slider to reset it」**, smoothing **0.35** / gain **1.15**.

[Mixel Live2D Studio](https://mixel.games/tools/live2d)도 상용(**Mixel Credits / AI Credits**). Follow / Demo / Track / Manual을 **Auto Show · Cursor · Face Track · Manual**로 두고 **60 FPS / 레이어 수** HUD를 올렸다. MIT 뱃지를 붙여도 다른 Studio가 아니다.

이건 UI / UX / 카피 문제다. 이 코드를 네트워크로 제공하면 [AGPL-3.0](../LICENSE). 캐릭터 아트는 [CC BY-NC-ND 4.0](./ASSETS_LICENSE.md)이며 상업 SaaS 불가. 이 Studio를 라벨만 갈아끼워 내놓지 마라.
