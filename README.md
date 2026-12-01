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
- Mirror your side of the board to create the opponent's side.
- Undo (Ctrl+Z), record and replay, and reset all cards to where they were imported.
- Export and import data (board, card images, replay) as a JSON file.

## Storage

Card images are stored in the browser's IndexedDB, and the board state in localStorage. Nothing is sent to any server. Clearing the browser's site data deletes them, so use "データ → 書き出し" to keep a backup.

## Notes

This project contains no card images or card data. Only use images you have the right to use.
