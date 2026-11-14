// The text font for PCEmu: code page 437 in 8 x 8, 8 x 14 and 8 x 16. GPL v2 or later, see LICENSE.
//
// Where the glyphs come from:
// - Most glyphs are from font8x8 by Daniel Hepper (https://github.com/dhepper/font8x8),
//   whose README and headers say "License: Public Domain". Its headers credit it as based on
//   Marcel Sondaar's font8_8.asm, also marked "License: Public Domain", whose author line reads
//   "Marcel Sondaar / International Business Machines (public domain VGA fonts)".
//   Tables used: font8x8_basic (ASCII), font8x8_ext_latin (U+00A0-U+00FF), font8x8_greek,
//   font8x8_box (U+2500-U+257F), font8x8_block (U+2580-U+259F) and font8x8_misc (₧ ƒ ª º ⌐ ≤ ≥).
//   font8x8 stores bit 0 as the leftmost pixel; the data below has the bits reversed.
// - Drawn by hand for PCEmu: the symbols 1-31 except ¶ and §, ⌂, the shades ░ ▒ ▓,
//   ∞ ∩ ≡ ⌠ ⌡ ≈ ∙ · √ ⁿ ■.
// - 8 x 14 and 8 x 16 are made from the 8 x 8 by repeating rows (see below).

// The 8 x 8 font: 16 hex digits a character (row 0 first, bit 7 = leftmost pixel),
// eight characters a string.
const DATA8 = [
  // 0-7: blank ☺ ☻ ♥ ♦ ♣ ♠ •
  '0000000000000000 3c42a581a599423c 3c7edbffdbe77e3c 66ffffff7e3c1800 183c7eff7e3c1800 183c3cdbffdb183c 183c7effff5a183c 0000183c3c180000',
  // 8-15: ◘ ○ ◙ ♂ ♀ ♪ ♫ ☼
  'ffffe7c3c3e7ffff 003c424242423c00 ffc3bdbdbdbdc3ff 0f03053944444438 3c4242423c187e18 181c16121070f060 3f3f21212367e240 995a3ce7e73c5a99',
  // 16-23: ► ◄ ↕ ‼ ¶ § ▬ ↨
  '80e0f8fef8e08000 020e3efe3e0e0200 183c7e18187e3c18 6666666666006600 7fdbdb7b1b1b1b00 3e63386c6c38cc78 00000000fefefe00 183c7e187e3c18ff',
  // 24-31: ↑ ↓ → ← ∟ ↔ ▲ ▼
  '183c7e1818181800 181818187e3c1800 00080cfe0c080000 002060fe60200000 0000c0c0c0fc0000 002466ff66240000 00183c7effff0000 00ffff7e3c180000',
  // 32-39: space ! " # $ % & '
  '0000000000000000 183c3c1818001800 6c6c000000000000 6c6cfe6cfe6c6c00 307cc0780cf83000 00c6cc183066c600 386c3876dccc7600 6060c00000000000',
  // 40-47: ( ) * + , - . /
  '1830606060301800 6030181818306000 00663cff3c660000 003030fc30300000 0000000000303060 000000fc00000000 0000000000303000 060c183060c08000',
  // 48-55: 0 1 2 3 4 5 6 7
  '7cc6cedef6e67c00 307030303030fc00 78cc0c3860ccfc00 78cc0c380ccc7800 1c3c6cccfe0c1e00 fcc0f80c0ccc7800 3860c0f8cccc7800 fccc0c1830303000',
  // 56-63: 8 9 : ; < = > ?
  '78cccc78cccc7800 78cccc7c0c187000 0030300000303000 0030300000303060 183060c060301800 0000fc0000fc0000 6030180c18306000 78cc0c1830003000',
  // 64-71: @ A B C D E F G
  '7cc6dededec07800 3078ccccfccccc00 fc66667c6666fc00 3c66c0c0c0663c00 f86c6666666cf800 fe6268786862fe00 fe6268786860f000 3c66c0c0ce663e00',
  // 72-79: H I J K L M N O
  'ccccccfccccccc00 7830303030307800 1e0c0c0ccccc7800 e6666c786c66e600 f06060606266fe00 c6eefefed6c6c600 c6e6f6decec6c600 386cc6c6c66c3800',
  // 80-87: P Q R S T U V W
  'fc66667c6060f000 78ccccccdc781c00 fc66667c6c66e600 78cce0701ccc7800 fcb4303030307800 ccccccccccccfc00 cccccccccc783000 c6c6c6d6feeec600',
  // 88-95: X Y Z [ \ ] ^ _
  'c6c66c38386cc600 cccccc7830307800 fec68c183266fe00 7860606060607800 c06030180c060200 7818181818187800 10386cc600000000 00000000000000ff',
  // 96-103: ` a b c d e f g
  '3030180000000000 0000780c7ccc7600 e060607c6666dc00 000078ccc0cc7800 1c0c0c7ccccc7600 000078ccfcc07800 386c60f06060f000 000076cccc7c0cf8',
  // 104-111: h i j k l m n o
  'e0606c766666e600 3000703030307800 0c000c0c0ccccc78 e060666c786ce600 7030303030307800 0000ccfefed6c600 0000f8cccccccc00 000078cccccc7800',
  // 112-119: p q r s t u v w
  '0000dc66667c60f0 000076cccc7c0c1e 0000dc766660f000 00007cc0780cf800 10307c3030341800 0000cccccccc7600 0000cccccc783000 0000c6d6fefe6c00',
  // 120-127: x y z { | } ~ ⌂
  '0000c66c386cc600 0000cccccc7c0cf8 0000fc983064fc00 1c3030e030301c00 1818180018181800 e030301c3030e000 76dc000000000000 10386cc6c6c6fe00',
  // 128-135: Ç ü é â ä à å ç
  '78ccc0cc78180c78 00cc00cccccc7e00 1c0078ccfcc07800 7ec33c063e663f00 cc00780c7ccc7e00 e000780c7ccc7e00 3030780c7ccc7e00 000078c0c0780c38',
  // 136-143: ê ë è ï î ì Ä Å
  '7ec33c667e603c00 cc0078ccfcc07800 e00078ccfcc07800 cc00703030307800 7cc6381818183c00 e000703030307800 c6386cc6fec6c600 30300078ccfccc00',
  // 144-151: É æ Æ ô ö ò û ù
  '1c00fc607860fc00 00007f0c7fcc7f00 3e6cccfeccccce00 78cc0078cccc7800 00cc0078cccc7800 00e00078cccc7800 78cc00cccccc7e00 00e000cccccc7e00',
  // 152-159: ÿ Ö Ü ¢ £ ¥ ₧ ƒ
  '00cc00cccc7c0cf8 c3183c66663c1800 cc00cccccccc7800 18187ec0c07e1818 386c64f060e6fc00 cccc78fc30fc3030 f8ccccfac6cfc6c7 0e1b183c1818d870',
  // 160-167: á í ó ú ñ Ñ ª º
  '1c00780c7ccc7e00 3800703030307800 001c0078cccc7800 001c00cccccc7e00 00f800f8cccccc00 fc00ccecfcdccc00 3c6c6c3e007e0000 386c6c38007c0000',
  // 168-175: ¿ ⌐ ¬ ½ ¼ ¡ « »
  '30003060c0cc7800 000000fcc0c00000 000000fc0c0c0000 c3c6ccde3366cc0f c3c6ccbd376fcfc0 1818001818181800 003366cc66330000 00cc663366cc0000',
  // 176-183: ░ ▒ ▓ │ ┤ ╡ ╢ ╖
  '8822882288228822 aa55aa55aa55aa55 77dd77dd77dd77dd 1010101010101010 10101010f0101010 101010f010f01010 28282828e8282828 00000000f8282828',
  // 184-191: ╕ ╣ ║ ╗ ╝ ╜ ╛ ┐
  '000000f010f01010 282828e808e82828 2828282828282828 000000f808e82828 282828e808f80000 28282828f8000000 101010f010f00000 00000000f0101010',
  // 192-199: └ ┴ ┬ ├ ─ ┼ ╞ ╟
  '101010101f000000 10101010ff000000 00000000ff101010 101010101f101010 00000000ff000000 10101010ff101010 1010101f101f1010 282828282f282828',
  // 200-207: ╚ ╔ ╩ ╦ ╠ ═ ╬ ╧
  '2828282f203f0000 0000003f202f2828 282828ef00ff0000 000000ff00ef2828 2828282f202f2828 000000ff00ff0000 282828ef00ef2828 101010ff00ff0000',
  // 208-215: ╨ ╤ ╥ ╙ ╘ ╒ ╓ ╫
  '28282828ff000000 000000ff00ff1010 00000000ff282828 282828283f000000 1010101f101f0000 0000001f101f1010 000000003f282828 28282828ff282828',
  // 216-223: ╪ ┘ ┌ █ ▄ ▌ ▐ ▀
  '101010ff10ff1010 10101010f0000000 000000001f101010 ffffffffffffffff 00000000ffffffff f0f0f0f0f0f0f0f0 0f0f0f0f0f0f0f0f ffffffff00000000',
  // 224-231: α ß Γ π Σ σ µ τ
  '000076dcc8dc7600 0078ccf8ccf8c0c0 fcccc0c0c0c0c000 0000fe6c6c6c6c00 fec6603060c6fe00 00007ed8d8d87000 00006666667c60c0 00007e18181a0c00',
  // 232-239: Φ Θ Ω δ ∞ φ ε ∩
  '187edbdbdb7e1800 386cc6fec66c3800 7cc6c6c66c6cee00 1c30187ccccc7800 00006c92926c0000 00006edbdb7e1800 000078c070c07800 0078cccccccc0000',
  // 240-247: ≡ ± ≥ ≤ ⌠ ⌡ ÷ ≈
  '00fc00fc00fc0000 18187e1818007e00 30180c1830007e00 0c1830180c007e00 0e1b181818181818 1818181818d87000 1818007e00181800 0076dc0076dc0000',
  // 248-255: ° ∙ · √ ⁿ ² ■ blank
  '386c6c3800000000 0000001818000000 0000000018000000 0f0c0c0cec6c3c1c 786c6c6c00000000 380c18303c000000 00003c3c3c3c0000 0000000000000000',
];

export const FONT8 = new Uint8Array(256 * 8);
DATA8.join(' ').split(' ').forEach((glyph, code) => {
  for (let row = 0; row < 8; row++) FONT8[code * 8 + row] = parseInt(glyph.substr(row * 2, 2), 16);
});

// Box-drawing and block characters 176-223 must touch the cell edges.
const isBox = code => code >= 176 && code <= 223;
// The shades ░ ▒ ▓ have a 2-row pattern, so taller cells just carry it on.
const isShade = code => code >= 176 && code <= 178;

// 8 x 14 row maps: which 8 x 8 row each of the 14 rows shows.
// Text: every row doubled except row 4 (the middle of letters) and row 7 (below descenders).
const MAP14_TEXT = [0, 0, 1, 1, 2, 2, 3, 3, 4, 5, 5, 6, 6, 7];
// Box and block: rows 3, 4 and 5 once each so double lines stay evenly spaced
// (lines at 6, 7 and 8), rows 0-2 and 6 doubled, row 7 three times. The edge rows
// are kept, so lines still meet the top and bottom, and ▀ / ▄ are 7 rows each.
const MAP14_BOX = [0, 0, 1, 1, 2, 2, 3, 4, 5, 6, 6, 7, 7, 7];

function makeTall(height, rowFor) {
  const font = new Uint8Array(256 * height);
  for (let code = 0; code < 256; code++) {
    for (let row = 0; row < height; row++) {
      const src = isShade(code) ? row & 1 : rowFor(code, row);
      font[code * height + row] = FONT8[code * 8 + src];
    }
  }
  return font;
}

// 8 x 14 (EGA).
export const FONT14 = makeTall(14, (code, row) => (isBox(code) ? MAP14_BOX : MAP14_TEXT)[row]);
// 8 x 16 (VGA): every row doubled.
export const FONT16 = makeTall(16, (code, row) => row >> 1);

// The glyph as lines of '#' and '.', for checks.
export function glyphText(font, height, code) {
  const lines = [];
  for (let row = 0; row < height; row++) {
    const bits = font[code * height + row];
    let line = '';
    for (let x = 0; x < 8; x++) line += bits & (0x80 >> x) ? '#' : '.';
    lines.push(line);
  }
  return lines.join('\n');
}
