#include <stdio.h>
#include <limits.h>
#include <stdlib.h>
#define N 4
#define SQ (N * N)
typedef unsigned int uint;
typedef struct { int x, y; } Pt;
typedef enum { RED, GREEN = 10, BLUE } Color;
enum Mode { A = -3, B, C = 'c' };
int g = 1; static int hidden = -7; int *pg = &g; char *names[] = {"zero", "one", "two"}; Pt pts[] = {{1, 2}, {3, 4}, 5, 6}; int tbl[][3] = {{1,2,3},{4,5,6}};
char msg[] = "tab\there\x21 \101 \"q\" " "joined"; int *ends[2] = {&tbl[1][2], tbl[0] + 1}; Pt *pp = &pts[1]; int *py = &pts[2].y;
int counter(void) { static int n = 5; static int arr[3] = {1, 2, 3}; arr[1] += n; return n++ + arr[1]; }
int sw(int x) { switch (x) { case -5: return 1; case 100000: return 2; case 'a': case 'b': x++; case 7: x += 2; break; default: x = -1; case 3: x *= 2; } return x; }
int isodd(int n); int iseven(int n) { return n == 0 ? 1 : isodd(n - 1); } int isodd(int n) { return n == 0 ? 0 : iseven(n - 1); }
void nothing(void) { return; } int side(int *p, int v) { *p += v; return v; }
int main(void) {
  printf("[%5d][%-5d][%05d][%+d][% d][%.3d][%8.3d][%-8.3d|]\n", 42, 42, 42, 42, 42, 7, 7, 7);
  printf("[%x][%X][%#x][%08x][%#010x][%o][%#o]\n", 255, 255, 255, 48879, 48879, 8, 8);
  printf("[%s][%10s][%-10s][%.2s][%c%c][%5c][%-5c]%%\n", "abc", "abc", "abc", "abc", 'x', 65, 'y', 'z');
  printf("[%*d][%-*d][%.*s][%u][%d]\n", 6, 1, 6, 2, 2, "xyz", UINT_MAX, INT_MIN);
  printf("[%d][%i][%ld][%u][%.0d][%5.0d]\n", INT_MAX, INT_MIN + 1, 5L, -1, 0, 0); puts(""); puts("line"); putchar('A'); putchar('\n');
  printf("%d %d %d %d\n", -7 / 2, -7 % 2, 7 / -2, 7 % -2); printf("%d %d %u %d\n", -8 >> 1, (int)(-8u >> 1), -1u / 2, -1 < 1u);
  printf("%d %d %d\n", INT_MIN / 2, INT_MIN % 3, INT_MAX + 1 < 0); printf("%d %d\n", (char)300, (char)-1); char c = 250; c += 10; printf("%d %d\n", c, c - 10 < 0); c = 0; c--; printf("%d\n", c);
  printf("%d %d %d %d\n", RED, BLUE, B, C); Color col = GREEN; printf("%d %d\n", col, (int)sizeof(Color)); printf("%s %s %d\n", names[1], *(names + 2), (int)(sizeof names / sizeof *names));
  printf("%s|%d\n", msg, (int)sizeof msg); printf("%d %d %d %d %d\n", *ends[0], *ends[1], pp->y, *py, (int)(sizeof pts / sizeof pts[0]));
  printf("%d ", counter()); printf("%d ", counter()); printf("%d\n", counter());
  for (int i = -6; i < 9; i++) printf("%d ", sw(i)); printf("%d %d %d\n", sw('a'), sw('b'), sw(100000)); printf("%d %d\n", iseven(10), isodd(7));
  int x = 5; { int x = 6; { int x = 7; printf("%d ", x); } printf("%d ", x); } printf("%d\n", x);
  int a = 0; int b = (a++, a++, a + 10); printf("%d %d\n", a, b); int t = 0; (a == 2) && side(&t, 3); (a == 3) && side(&t, 100); (a == 2) || side(&t, 1000); printf("%d\n", t);
  int i = 0; while (1) { if (++i > 10) break; if (i % 3) continue; printf("%d,", i); } do i--; while (i > 4); printf("%d\n", i); for (;;) { if (!i--) break; } printf("%d\n", i);
  uint u = 5; u -= 6; printf("%u %d\n", u, u > 100); int sh = 33; printf("%d %d\n", 1 << (sh & 31), 0x80000000u >> 31); printf("%d\n", SQ + !x + !!x + ~x + -x);
  *pg = 12; printf("%d %d\n", g, hidden); Pt p = {.y = 4, .x = 3}, q = p; q.x = 9; Pt *r = &q; r->y += r->x; printf("%d %d %d\n", p.x, q.y, (*r).x); if (r && r->x == 9 && pp != NULL) printf("ok\n"); int *np = 0; printf("%d %d\n", np == NULL, !np);
  char str[10] = "hey"; char *s = str; while (*s) s++; *s++ = '!'; *s = 0; printf("%s %d\n", str, (int)(s - str)); int arr[5] = {5,4,3,2,1}; int *e = arr + 4; printf("%d %d %d %d\n", *e--, *--e, e[-1], (int)(&arr[4] - &arr[1])); int k = 1; arr[k++] += 10; arr[++k] <<= 2; printf("%d %d %d\n", arr[1], arr[3], k);
  unsigned h = 5381; for (char *z = "hash me"; *z; z++) h = h * 33 ^ *z; printf("%u %x\n", h, h % 1000003u); nothing(); (void)x; printf("%d %d\n", (int)sizeof(int[3][4]), (int)sizeof(char *)); printf("%s", x > 3 ? "big\n" : "small\n"); printf("%d%c", printf("abc\n"), '\n');
  return g;
}
