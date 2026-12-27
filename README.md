# Single Step

![Single Step](preview.jpg)

Write C in the browser. It compiles to real 32-bit ARM machine code, and you run it one instruction or one C line at a time, forwards or backwards.

- **Memory** draws the call stack, the heap and every pointer. Yellow marks what the last step changed. Freed blocks turn red, and blocks nothing points to are dashed.
- **The strip at the bottom** is the whole run: height is how deep the calls go, colour is the function, red ticks are cache misses. Drag it to travel in time.
- **Registers** show all 32 bits. **Cache** shows hits and misses, and lets you change its size. **Pipeline** shows where cycles are lost.
- Click a line number to stop there. Click an instruction to run to it.
- **Copy link** puts your whole program in the link. Nothing is uploaded.

Keys: left and right arrows step, space plays, Home and End jump. In the editor, press Esc then Tab to move out.

## Run it

It is plain files with no build step, but browsers only load it from a web address, not from a double-click:

    npx serve .

## Test it

    node --test

[API.md](API.md) describes the engine for anyone who wants to use it without the screen.
