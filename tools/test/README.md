# PCEmu's tests

`npm test` (or `node tools/test/run-all.mjs`) runs three files:

| File | What it checks |
| --- | --- |
| `api.mjs` | the machine in Node as Hewco BASIC uses it, with small programs written for these tests: DOS (printing, exit codes, the PSP, the command tail, the environment, memory), an EXE with relocations and a far call, the timer (rate, latch, mode 2), the interrupt controller (mask, EOI), HLT, the keyboard (IRQ 1 scan codes, INT 16h, DOS's line input), mode 13h (all 64000 bytes), the DAC, Mode X (planes, latches, page flips latched at retrace, 320 x 240 timing), line compare, pel panning, the CGA's mode 4 on every card, the EGA's write modes 0-3, read modes 0-1 and logical functions, modes 0Dh/10h/12h, the 200-line modes' RGBI colours, the ROM font, AdLib detection and a note, the speaker (timer channel 2 and port 61h toggling), the Sound Blaster (the DSP's reset, version, single-cycle and auto-initialise DMA output with IRQ 7 at the rate's time, the sound it makes, pause and continue, DAh, the IRQ's acknowledgement, direct output, the speaker off, BLASTER in the environment, save states) and the DMA controller (the 64K page wrap, terminal count, the flip-flop), the joystick's timing and buttons, the mouse driver (reset, position, handler, presses, ranges, cursor), files on C:, the debugger's traps, save states, exceptions, the teletype |
| `cpu-tests.mjs` | the SingleStepTests 80286 and 80386 real-mode suites (skipped if not fetched) |
| `browser.mjs` | the page in a headless Chrome or Edge, and Hewco's way of embedding it (skipped if no browser is found; set `BROWSER` to one) |

`npm run test:quick` runs only the first 100 tests of each CPU file. `asm.mjs` is a small
16-bit assembler (Intel syntax) the test programs are written in; there is no NASM here.

## The CPU suites

They are not in the project (`tools/test/downloads/` is in `.gitignore`): about 330 MB for
the 286 and 600 MB for the 386. To get them:

```
npm run fetch-tests              (or: node tools/test/fetch-cpu-tests.mjs [286] [386])
```

| Folder | What | From | Licence |
| --- | --- | --- | --- |
| `downloads/80286/v1_real_mode/` | 326 files, 1.48 million tests, from a Harris 80C286 | https://github.com/SingleStepTests/80286 (Daniel Balsom) | MIT |
| `downloads/80386/v1_ex_real_mode/` | 941 files, 1.76 million tests, from an Intel 386EX | https://github.com/SingleStepTests/80386 (Daniel Balsom) | MIT |

Each test sets the registers and memory, runs the instruction to the HLT after it, and
compares every register and the memory the test lists. Tests on the suites' revocation lists
are skipped. Undefined flags are masked as each file's RMSK says (the 286's files have them).
The 386's files have none, so for them the flags Intel's manuals call undefined after each
instruction (BT*, BSF/BSR, SHLD/SHRD, MUL/IMUL, DIV/IDIV, the shifts, AAA/AAS/DAA/DAS, AAM/AAD,
AF after the logical instructions) are masked; the runner prints how many files that was.

```
node tools/test/cpu-tests.mjs                 every test of both suites (about 30 s)
node tools/test/cpu-tests.mjs 286             one suite
node tools/test/cpu-tests.mjs 386 0FA3 66     only files whose names start so
node tools/test/cpu-tests.mjs --quick         the first 100 tests of each file
node tools/test/cpu-tests.mjs --show 3        print up to 3 failures a file
node tools/test/cpu-tests.mjs 386 --dump D2.4 21 38    those tests' registers as JSON
```

## Results (14 November 2026)

| Suite | Pass |
| --- | --- |
| 80286 real mode | 1 477 802 of 1 477 997 (99.987%) |
| 80386 real mode | 1 758 379 of 1 758 699 (99.982%) |

What still fails is the CPUs' own odd behaviour in corners no program relies on:

- 286: a word access at offset FFFFh in a REP string instruction faults with SI, DI and CX
  moved in ways that differ by case (`A5`, `A7`, `AB`, `6D`: 179 tests); IDIV with quotients
  the 286 should refuse but doesn't (4); AAM 0 changing flags before its fault (9); PUSHA / POP
  m16 with the stack wrapping (3).
- 386: shifts of a byte by 9 to 31 (CL), where the 386's carry comes from wider internal
  shifting (`D2.4`, `D2.5`: 283); PUSHAD with the stack wrapping (8); `IN EAX` from the test
  rig's ports (6); a few others (23).

The 8088 suite is not run: the 286 and later differ from the 8088 in the very things it
tests most closely (the pushed IP of a divide error, PUSH SP, shift counts, the flags' high
bits, undefined opcodes), and the 286 suite covers the same instructions on a CPU PCEmu has.
