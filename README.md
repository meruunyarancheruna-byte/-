# Card Table

A generic, browser-based card table for playing card games by hand. It does not enforce any game rules; you move cards yourself.

## How to run

Open `index.html` in a browser (Chrome or Edge recommended). No build step or server is needed.

## Features

- **Import cards from an image**: load an image where cards are laid out in a grid, drag to select the area, set the rows, columns and gaps, and cut it into individual cards. Blank cells are skipped automatically, and you can click a cell to include or exclude it.
- **Play**: drag cards between zones, flip them (double-click), turn them sideways, add counters, draw from and shuffle piles, and look through a pile.
- **Board editor**: add, move, resize, rename and recolor zones. Three zone types:
  - Slot: holds a card, with cards stacked underneath
  - Pile: a stack showing only its top card (deck, discard and so on)
  - Spread: cards laid out side by side (hand and so on)
- **Copies**: in the image import, switch the click action to "枚数を増やす" (or Shift+click a cell) to add 2 or 3 copies of a card.
- **Card details**: click a card to show it large in the side panel, and give it a name and a memo.
- **Marks**: from the card menu, mark a card as activated (a flash that also shows in the replay), add it to a numbered chain, target it, highlight it, or mark it as negated. "すべてのマークを外す" clears them.
- **Tokens**: right-click an empty zone to place a card with no image, labelled with a name you type.
- Mirror your side of the board to create the opponent's side.
- Undo (Ctrl+Z) and redo (Ctrl+Y or Ctrl+Shift+Z).
- **Record and replay**: the record button shows how many actions have been recorded, and "テキスト表示" records a large on-screen caption (for example "ターン終了"). In the replay, cards animate to their new place. You can play at 0.5x to 3x, use Space to play or pause and the arrow keys to step, jump to any action in the history list, and continue playing from any point.
- **Replay editing**: insert a pause (0.5, 1 or 1.5 seconds) or a caption after the selected action, merge an action with the one before it so both happen at once, and delete inserted pauses and captions.
- Reset all cards to where they were imported (tokens and marks are removed).
- Export and import data (board, card images, replay) as a JSON file.

## Not supported

- Playing together (both people moving cards) is not supported yet; only spectating is.
- Saved share URLs: a replay cannot be opened later from a link. Use the data export to pass a board and replay to someone else.
- Card recognition and card databases: card names are typed by hand.

## Spectating

- Press 観戦 → 観戦ルームを作る to get a 6-character code and a URL. Anyone who opens the URL, or enters the code under ほかの人の盤面を見る, sees your board live. They cannot change it.
- Viewers see card moves, marks, the activation flash, captions, and your replay when you play one.
- Face-up cards (including your hand) are visible to viewers. Images of face-down cards are not sent.
- Viewers keep their own board saved and untouched while watching.
- The connection is made browser to browser with WebRTC through [PeerJS](https://peerjs.com/), loaded from cdn.jsdelivr.net. Only the connection setup goes through the free public PeerJS server, which has no uptime guarantee. Some networks (often mobile data) block direct connections; Wi-Fi works more reliably.
- Spectating stops when the host closes the page or the phone locks its screen.

## Using it on a phone

- On a narrow screen (under 700px wide), the first launch uses a portrait board sized for phones. To switch later, open 盤面編集 and choose 初期レイアウト（スマホ） or 初期レイアウト（PC）. Switching the layout removes the cards on the board.
- Drag with your finger to move a card, long-press for the menu, and double-tap to flip a card.
- The toolbar is one row; swipe it sideways to reach the other buttons.
- The phone needs to open the page from a web address, so the files must be hosted somewhere (for example GitHub Pages).

## Storage

Card images are stored in the browser's IndexedDB, and the board state in localStorage. Nothing is sent to any server. Clearing the browser's site data deletes them, so use "データ → 書き出し" to keep a backup.

## Notes

This project contains no card images or card data. Only use images you have the right to use.
