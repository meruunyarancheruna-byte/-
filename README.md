# Card Table

A generic, browser-based card table for playing card games by hand. It does not enforce any game rules; you move cards yourself.

## How to run

Open `index.html` in a browser (Chrome or Edge recommended). No build step is needed. Yu-Gi-Oh! card recognition needs the page to be served over HTTP (for example the GitHub Pages site, or `python3 -m http.server`), not opened as a file.

## Features

- **Import cards from an image**: choose a deck-list image and the cards are found and cut out one by one automatically. Cards split into blocks by headings (for example main deck / extra deck / side deck) become separate groups, and you choose where each group goes, or 取り込まない to leave it out. By default the groups go to your deck, except that with three groups (main / extra / side deck) the third is left out. The choices are remembered for the next import. Click a card to leave it out. The deck is shuffled after adding (can be turned off).
  - Automatic detection expects cards of the same size in a grid on a plain background. If it does not find the cards, switch to 手動で指定: drag to select the area, set the rows, columns and gaps, and cut it into cards. Blank cells are skipped automatically.
- **Yu-Gi-Oh! card recognition**: tick 遊戯王カードを判定して名前を付ける in the import dialog and each card cut from the image is matched by its artwork against an index of about 14,500 cards (`data/ygo/`), then named. Select a card and press カード詳細を表示 (on phones, the round button at the bottom right) to see its Japanese name, stats and text. カードを変更 lists the other likely cards and searches by name (Japanese or English); a card added without recognition can be recognised later with 遊戯王カードを判定.
  - Recognition can be wrong, and cards released after the index was built are not found. Pendulum cards (wide artwork) are matched less reliably.
  - Card text is not stored in this site: it is read from [YGOJSON](https://github.com/iconmaster5326/YGOJSON) when the details are opened (and, for cards YGOJSON does not have yet, in English from the [YGOPRODeck API](https://ygoprodeck.com/api-guide/)). This needs an internet connection, and stops working if those services change.
  - The index holds only card ids, names and a 12 x 12 colour thumbnail of each artwork. It is rebuilt with `tools/ygo_index.py` (see the comment at the top of that file for the inputs).
- **Play**: drag cards between zones, flip them (double-click), turn them sideways, add counters, draw from and shuffle piles, and look through a pile.
- **Deleting cards**: from a card's menu, このカードを削除 deletes that card, and 「…」のカードをすべて削除 empties its zone (for a pile, use the pile's menu). 元に戻す brings them back. Images of deleted cards are removed from the browser's storage once nothing refers to them (they are kept while you can still undo).
- **Changing the layout** keeps the cards: each card moves to the zone with the same name on the same side, or to that side's deck.
- **Board editor**: add, move, resize, rename and recolor zones. Three zone types:
  - Slot: holds a card, with cards stacked underneath (5 per side in the default layouts). The default layout (530 x 875, the same on PCs and phones; the presets leave a clear gap between zones) has, per side, メイン1-5 with EXデッキ (face down) on the left and 墓地 on the right, 魔罠1-5 (spell / trap zones, the same size and columns as メイン) with 山札 on the right, and 手札, plus two EXモンスターゾーン slots in the middle used by both players. 盤面編集 → 初期レイアウトに戻す switches to it
  - Pile: a stack showing only its top card (deck, discard and so on)
  - Spread: cards laid out side by side (hand and so on)
- **Duel Masters decks**: in the import dialog, デュエマのデッキ adds a deck made on the デュエマ一人回し page, or a text list (`枚数 カード名`, with `[超次元]` / `[超GR]`), to your side or the opponent's: the main deck to 山札, the rest to 超次元 / 超GR. Cards show their name with the civilisation colour, and their text in the details panel, when the card data has been loaded on the デュエマ一人回し page; card images set on that page are used too.
- **Copies**: in the image import, switch the click action to "枚数を増やす" (or Shift+click a cell) to add 2 or 3 copies of a card.
- **Card details**: click a card to show it large in the side panel, and give it a name and a memo.
- **Marks**: from the card menu, mark a card as activated (a flash that also shows in the replay), add it to a numbered chain, target it, highlight it, or mark it as negated. "すべてのマークを外す" clears them.
- **Tokens**: right-click an empty zone to place a card with no image, labelled with a name you type.
- **Board size**: in 盤面編集, set the width and height, or use 真ん中を広げる (taller, with the new room between the two sides: your zones move down) and 右を広げる. New zones are placed in the middle. The whole board is always scaled to fit the screen, so a bigger board shows smaller cards.
- **Layout presets**: in 盤面編集, choose 遊戯王風, 遊戯王＋シールド・マナ (the 遊戯王 field plus シールド and マナ zones), デュエマ or デュエマ＋除外ゾーン (with a face-up 除外 pile beside the hand), and apply it to 両方 (both sides), 自分側だけ or 相手側だけ. Applying one side keeps the other side's zones and cards, and resizes the board to fit.
- **Random choices and shuffling** (in the menu of a hand, a slot or another zone that is not a pile, or of a card in it): ランダムに1枚選ぶ highlights one card at random; for a hand, ランダムに1枚山札に戻す… puts a random card on top of the deck, at the bottom, or into it and shuffles; 並びをシャッフル / 重なったカードをシャッフル shuffles the cards of a hand or of a slot's stack. In a pile's 中身を見る, ランダムに選ぶ lets you tap the cards it may be (or すべて候補にする) and then 候補からランダムに1枚 highlights one of them. The history records the random choice without naming a hidden card.
- **Face-down cards in a pile** (the deck, for example) cannot be looked at by selecting or dragging them, not even your own deck's top card: open the pile with 中身を見る to see them.
- **最初のデッキの中身を見る**: in a pile's menu, lists every card that was put into that pile when it was imported, wherever it is now (the deck before any draws). Only for your own piles.
- **EXデッキ** piles (the pile setting EXデッキとして扱う; on by default for EXデッキ): no shuffle, no top or bottom (cards just go 「EXデッキへ」), and a card that did not start in that EXデッキ goes in face up.
- **Activating a hidden card** shows it: a hand card becomes 公開, a face-down card on the field turns face up (like a set card), and a face-down card in a pile turns face up for a moment.
- **外部ゾーン**: a zone with the 役割 外部ゾーン, or with 引いたカードの行き先 set to なし, is never drawn from (EXデッキ, 超次元 and 超GR are set up this way). Its menu still shuffles and shows the cards.
- **Duel Masters helpers** (zones with a 役割 / role): tap a card in a マナ zone to turn it (マナを捻る) and tap again to untap; マナチャージ in a card's menu; ブレイク（手札へ） for cards in a シールド zone; 「…」をすべてアンタップ, and 自分側をすべてアンタップ from an empty spot; on a deck, ゲーム開始 (shuffle, 5 shields, draw 5) and ターン開始 (untap your side, draw 1). In a spread, turned cards get the extra room they need.
- **Zone owner (所属)**: 自分, 相手 or 両方. A 両方 zone is used by both players: it is never hidden as a secret zone, keeps its name on the other player's screen, a card drawn from it goes to the drawer's hand, and 相手側に反転コピー keeps it as it is.
- Mirror your side of the board to create the opponent's side.
- Undo (Ctrl+Z) and redo (Ctrl+Y or Ctrl+Shift+Z).
- **Record and replay**: the record button shows how many actions have been recorded, and "テキスト表示" records a large on-screen caption (for example "ターン終了"). In the replay, cards animate to their new place. You can play at 0.5x to 3x, use Space to play or pause and the arrow keys to step, jump to any action in the history list, and continue playing from any point.
- **Replay editing**: insert a pause (0.5, 1 or 1.5 seconds) or a caption after the selected action, merge an action with the one before it so both happen at once, and delete inserted pauses and captions.
- Reset all cards to where they were imported (tokens and marks are removed).
- Export and import data (board, card images, replay) as a JSON file.

## Not supported

- Game rules: the table does not check moves or turns.
- Saved share URLs: a replay cannot be opened later from a link. Use the data export to pass a board and replay to someone else.
- Card recognition for games other than Yu-Gi-Oh!: card names are typed by hand.

## Rooms: playing together and spectating

- Press ルーム → ルームを作る to get a 6-character code and two URLs: one for your opponent and one for spectators. Others can also enter the code under ほかの人のルームに入る.
- **Opponent**: one person can join as your opponent. Both of you move cards at the same time. The opponent sees the board upside down, so their own side is at the bottom. Undo and redo are shared: they undo the last action, whoever made it.
- **Hidden hands**: during a match, cards in a secret zone are shown face down to everyone except the player on that side. By default the hands (spread zones) are secret; change this per zone in 盤面編集 (対戦中、持ち主以外には裏向きで見せる). The names, memos and images of cards a player cannot see are not sent to them.
- **Showing your hand (公開)**: in a hand card's menu, 相手に公開する shows that card to the opponent and spectators (相手 sees its face, name and text); 「手札」をすべて公開 shows the whole hand. 公開をやめる hides it again, and a shown card is hidden again when it leaves the hand. Shown cards have a 公開 mark on your screen. Only the owner can show their hand.
- **Letting the opponent look at a face-down card**: in the menu of one of your face-down cards (not in a pile), 裏向きのまま相手に見せる lets the opponent and spectators see its face in the details panel while it stays face down on the board (marked 確認可). 相手の確認をやめる, moving it, or turning it face up ends this.
- **Activating a card from a pile** (the deck, for example, through 中身を見る): if it is face down, it turns face up on top of the pile for a moment (about 1.5 seconds) on every screen, then is face down again.
- **Spectators** see the room host's view live (the opponent's hand stays hidden) and cannot change anything. A second person who tries to join as the opponent joins as a spectator.
- The room host's board is the real one: it is saved on the host's device, recordings made by the host include the opponent's actions, and the host keeps layout editing, reset and data import. The opponent's own saved board is set aside while they play and comes back when they leave.
- Rooms go through Firebase Realtime Database (project `duelsimulator-77592`, free Spark plan), with anonymous sign-in. The room host writes one view for the opponent and one for spectators; the opponent sends only what changed. The room is deleted when the host closes the page.
- The security rules are in `database.rules.json`. They must be published in the Firebase console (Realtime Database → Rules) whenever they change. They let only the host change the board, let only the opponent and the host read the opponent's view, and do not let anyone list rooms. Anyone who knows a room code can watch it.
- The Firebase settings in `js/firebase-config.js` are meant to be public; the rules protect the data.
- The free plan has usage limits (stored data, downloads, connections). When they run out, rooms stop working until the next period; nothing is charged on the free plan.
- This is not a secure game server: the room host's browser holds every card, so the host could look at the opponent's hidden cards with developer tools.

## Using it on a phone

- The default layout is portrait and fits phones and PCs alike. Switching the layout keeps the cards (see Changing the layout).
- Drag with your finger to move a card, long-press for the menu, and double-tap to flip a card. A quick flick sends a card to the first zone in that direction, even if your finger stops short of it.
- Swiping on an empty part of the board (no zone or card under the finger) scrolls the page; on zones and cards a swipe moves cards.
- The toolbar stays at the top of the screen. On phones, ↑ 盤面 goes back to the board and ↓ 設定・情報 goes to the panel below it (layout settings and card details).
- Press ↻ 更新 in the toolbar, or pull down from the toolbar or the panel below the board, to reload the page (it also works when the page is opened from the home screen). Pulls that start on a zone or card move cards instead; pulls from an empty part of the board reload too. While you are recording, or hosting a room, it asks first.
- The toolbar is one row; swipe it sideways to reach the other buttons.
- The phone needs to open the page from a web address, so the files must be hosted somewhere (for example GitHub Pages).

## デュエマ一人回し (dm/)

- A Duel Masters solo-practice page by a friend, ported with permission (the デュエマ一人回し button in the toolbar). Deck building with card search and a text format (`枚数 カード名`, with `[超次元]` and `[超GR]` sections), and a match against a simple bot.
- The card database (`cards.json`, official card names and text) is **not** in this repository. Each user chooses the file once under カードデータ; it is kept in that browser (IndexedDB). `.gitignore` keeps `cards.json` out of the repository.
- Changes from the original: the card data loader, a card back drawn with CSS instead of an image, and links to the card table.

## Installing as an app

- The page is an installable web app (PWA). On Android Chrome, press アプリにする in the toolbar when it appears, or use the browser menu (アプリをインストール / ホーム画面に追加). On iPhone Safari, use the share button → ホーム画面に追加.
- Installed, it opens full screen from its icon. Use ↻ 更新 or pull down from the toolbar to reload.
- It opens without a connection (rooms need one). Online, every file is fetched fresh, so updates show up on the next reload. The offline copy is handled by `sw.js`; the app details are in `manifest.webmanifest` and `icons/`.

## Long presses

Page text is not selectable, so a long press opens the card menu instead of selecting text (text boxes can still be selected and edited).

## Storage

Card images are stored in the browser's IndexedDB, and the board state in localStorage. Nothing is sent to any server. Clearing the browser's site data deletes them, so use "データ → 書き出し" to keep a backup.

## Notes

This project contains no card images or card data. Only use images you have the right to use.
