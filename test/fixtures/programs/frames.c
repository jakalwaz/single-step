#include <stdio.h>
#include <stdlib.h>
struct Big { int id; char tag[7]; int v[40]; char end; };
struct Tiny { char a, b, c; };
struct One { int v; };
struct Two { int a; int b; };
struct Huge { char data[5000]; int tail; };
struct Big gbig = { 9, "abcdef", {1,2,3}, 'z' };
struct Huge gh;
struct Big make(int id, char c) { struct Big b = {0}; b.id = id; b.end = c; for (int i = 0; i < 40; i++) b.v[i] = i * id; return b; }
struct Tiny tiny(int x) { struct Tiny t = { x, x + 1, x + 2 }; return t; }
struct One one(int x) { struct One o; o.v = x * 2; return o; }
int sum(struct Big b, int k, struct Tiny t, struct Two w, char c, unsigned u) { int s = 0; for (int i = 0; i < 40; i++) s += b.v[i]; b.id = 0; return s + k + t.a * 2 + t.b * 3 + t.c * 5 + w.a - w.b + c + (int)u; }
int split(int a, int b, int c, struct Two w, int d) { return a + 10*b + 100*c + 1000*w.a + 10000*w.b + 100000*d; }
int many(int a, char b, int c, char d, int e, char f, int g, char h, int i, int j) { return a - b + c * d - e + f * g - h + i * j; }
int deep(int n) { int pad[600]; pad[0] = n; pad[599] = n * 2; if (n == 0) return 1; return deep(n - 1) + pad[599] - pad[0]; }
int first_big(void) { int a[1500]; int x = 5; char c = 'q'; int b[1500]; int y = 6; char s[] = "local string that is longer than eight words of text"; a[0] = 1; a[1499] = 2; b[0] = 3; b[1499] = 4; y += x; c++; x *= y; int *p = &y; *p += 1; b[y] = 77; return a[0] + a[1499]*10 + b[0]*100 + b[1499]*1000 + x + y + c + s[10] + b[12]; }
int main(void) {
  struct Big b = make(3, 'e'), c;
  c = b; c.id++;
  struct Big arr[3];
  for (int i = 0; i < 3; i++) arr[i] = make(i, 'a' + i);
  arr[1] = arr[2]; arr[0] = (b.id > 2) ? arr[2] : arr[1];
  struct Two w = {7, 8}; int k = 2;
  printf("%d %d %d %c\n", b.id, c.id, arr[1].v[39], arr[0].end);
  printf("%d\n", sum(b, 1, tiny(4), w, 'x', 3000000000u));
  printf("%d\n", sum(make(k, k), k, tiny(k + sum(c, 1, tiny(1), w, 'y', 2)), w, 'x', 5));
  printf("%d %d\n", split(1,2,3,w,4), many(1,2,3,4,5,6,7,8,9,10));
  printf("%d %d %d %d %d %d %d %d\n", many(300,300,3,4,5,6,7,8,9,k++), k, 1, 2, 3, one(21).v, tiny(250).c, make(5,6).v[2]);
  printf("%d %d\n", deep(20), first_big());
  struct Huge h = {"hi"}; h.tail = 42; gh = h; struct Huge h2 = gh; h2.data[4999] = 'k'; h = h2;
  printf("%s %d %c %d\n", gh.data, gh.tail, h.data[4999], (int)sizeof(struct Huge));
  struct Tiny ts[5]; for (int i = 0; i < 5; i++) ts[i] = tiny(i * 10); ts[2] = ts[4];
  printf("%d %d %d %d\n", ts[2].a, ts[3].b, ts[4].c, (int)sizeof ts);
  int z[100] = {1, [50] = 5, [99] = 9}; char cz[37] = {1,2,3}; int s = 0; for (int i = 0; i < 100; i++) s += z[i]; for (int i = 0; i < 37; i++) s += cz[i];
  printf("%d %s %d\n", s, gbig.tag, gbig.v[2]);
  int m[2][3][4]; int q = 0; for (int i = 0; i < 2; i++) for (int j = 0; j < 3; j++) for (int l = 0; l < 4; l++) m[i][j][l] = q++;
  int (*pm)[3][4] = m; int (*row)[4] = &m[1][1]; printf("%d %d %d %d\n", pm[1][2][3], (*row)[2], **m[1], (int)(row - m[1]));
  struct Two *pt = (struct Two *)malloc(3 * sizeof *pt); struct Two *pe = pt + 3; int n = 0; for (struct Two *p = pt; p < pe; p++) { p->a = n++; p->b = n; } printf("%d %d %d\n", (int)(pe - pt), pt[2].b, (pt + 1)->a); free(pt);
  return 0;
}
