# Contributing · 贡献指南

English, 中文, 한국어, and 日本語 below. PRs that skip an Issue are rejected by CI.

先开 Issue，再用 `Fixes #编号` 开 PR。没有 Issue 的 PR 会被 GitHub Actions 关掉检查。

## 1. Talk first

| You want to… | Use |
|---|---|
| Report a bug | [Bug report](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=01-bug-report.yml) |
| Propose a concrete feature | [Feature request](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=02-feature-request.yml) |
| Fix docs / the Agent Skill | [Docs](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=03-docs.yml) |
| Track a character remake | [Character remake](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=04-character-remake.yml) |
| Ask how to run it | [Discussions › Q&A](https://github.com/Misakago/langcore-live2d-studio/discussions/categories/q-a) |
| Show a finished rig | [Discussions › Show and tell](https://github.com/Misakago/langcore-live2d-studio/discussions/categories/show-and-tell) |

Search existing issues before opening a new one.

## 2. Issue before PR

1. Open an issue and wait for a maintainer label (`status: confirmed` or a short “go ahead”).
2. Branch from `main`.
3. In the PR body, put **one** GitHub closing keyword pointing at **that issue**, for example:

   ```text
   Fixes #42
   ```

   `Closes` and `Resolves` also work. Linking another PR (`Fixes #12` when #12 is a pull request) does **not** count.
4. Dependabot is exempt. Everyone else, including maintainers, is not.

## 3. Local loop

```bash
npm install
npm run dev
npm run check:packs
```

Do not commit webcam recordings of other people. Character art you add must match [ASSETS_LICENSE.md](../docs/ASSETS_LICENSE.md) (CC BY-NC-ND 4.0) or live outside `public/model/`.

## 4. Review bar

- Keep the WebGL2 engine **zero Cubism SDK**.
- Match existing i18n keys if you add UI copy (zh-CN / zh-TW / en / ja / ko).
- One concern per PR.

## 5. Newcomers

Filter issues by [`good first issue`](https://github.com/Misakago/langcore-live2d-studio/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) or [`help wanted`](https://github.com/Misakago/langcore-live2d-studio/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22).

## 한국어

이슈를 먼저 연 다음 `Fixes #번호`로 PR을 올리세요. Issue가 없는 PR은 GitHub Actions가 검사를 실패시킵니다.

### 먼저 이야기하기

| 하고 싶은 일 | 사용 |
|---|---|
| 버그 신고 | [Bug report](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=01-bug-report.yml) |
| 기능 제안 | [Feature request](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=02-feature-request.yml) |
| 문서 / Agent Skill 수정 | [Docs](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=03-docs.yml) |
| 캐릭터 리메이크 추적 | [Character remake](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=04-character-remake.yml) |
| 실행 방법 질문 | [Discussions › Q&A](https://github.com/Misakago/langcore-live2d-studio/discussions/categories/q-a) |
| 완성된 리그 공유 | [Discussions › Show and tell](https://github.com/Misakago/langcore-live2d-studio/discussions/categories/show-and-tell) |

기존 이슈를 먼저 검색하세요.

### PR 전에 Issue

1. 이슈를 열고 메인테이너 라벨(`status: confirmed` 또는 짧은 “go ahead”)을 기다리세요.
2. `main`에서 브랜치를 만드세요.
3. PR 본문에 **그 이슈**를 가리키는 GitHub closing keyword를 **하나** 넣으세요. 예:

   ```text
   Fixes #42
   ```

   `Closes`와 `Resolves`도 됩니다. 다른 PR을 가리키는 링크(`#12`가 pull request일 때 `Fixes #12`)는 **인정되지 않습니다**.
4. Dependabot만 예외입니다. 메인테이너를 포함한 다른 모든 사람은 해당됩니다.

### 로컬 루프

```bash
npm install
npm run dev
npm run check:packs
```

웹캠으로 찍은 다른 사람의 영상은 커밋하지 마세요. 추가하는 캐릭터 아트는 [ASSETS_LICENSE.md](../docs/ASSETS_LICENSE.md) (CC BY-NC-ND 4.0)와 맞거나 `public/model/` 바깥에 두세요.

## 日本語

Issue を先に作成し、PR では `Fixes #番号` でその Issue を参照してください。Issue のない PR は GitHub Actions のチェックで失敗します。

### まず相談する

| やりたいこと | 使うもの |
|---|---|
| バグ報告 | [Bug report](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=01-bug-report.yml) |
| 機能の提案 | [Feature request](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=02-feature-request.yml) |
| ドキュメント / Agent Skill の修正 | [Docs](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=03-docs.yml) |
| キャラクターのリメイク追跡 | [Character remake](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=04-character-remake.yml) |
| 実行方法の質問 | [Discussions › Q&A](https://github.com/Misakago/langcore-live2d-studio/discussions/categories/q-a) |
| 完成したリグの共有 | [Discussions › Show and tell](https://github.com/Misakago/langcore-live2d-studio/discussions/categories/show-and-tell) |

既存の Issue を先に検索してください。

### PR の前に Issue

1. Issue を作成し、メンテナーのラベル（`status: confirmed` または短い「go ahead」）を待ちます。
2. `main` からブランチを作成します。
3. PR 本文に、**その Issue** を指す GitHub の closing keyword を **1 つ**だけ書きます。例:

   ```text
   Fixes #42
   ```

   `Closes` と `Resolves` も使えます。別の PR を指すリンクは認められません。

### ローカルでの確認

```bash
npm install
npm run dev
npm run check:packs
```

## 行为守则

See [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md). Security reports: [SECURITY.md](./SECURITY.md).
