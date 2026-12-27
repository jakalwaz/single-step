// Short programs, each chosen to make one view of the tool interesting. String.raw keeps \n as written.
const c = (strings) => String.raw(strings).trim() + '\n';

export const examples = [
  {
    id: 'swap',
    title: 'Swap with pointers',
    blurb: 'Watch two addresses travel into a function and change variables that live in main.',
    source: c`
#include <stdio.h>

// Changing a copy does nothing outside this function.
void swap_wrong(int a, int b) {
    int t = a;
    a = b;
    b = t;
}

// With addresses we can reach back into the caller's frame.
void swap(int *a, int *b) {
    int t = *a;
    *a = *b;
    *b = t;
}

int main(void) {
    int x = 3;
    int y = 7;
    swap_wrong(x, y);
    printf("after swap_wrong: x=%d y=%d\n", x, y);
    swap(&x, &y);
    printf("after swap:       x=%d y=%d\n", x, y);
    return 0;
}`,
  },
  {
    id: 'recursion',
    title: 'Recursion: factorial and Fibonacci',
    blurb: 'Each call gets its own stack frame. Watch them pile up, then unwind.',
    source: c`
#include <stdio.h>

int factorial(int n) {
    if (n <= 1) return 1;          // base case: stop here
    return n * factorial(n - 1);   // n is needed after the call, so it stays in this frame
}

int fib(int n) {
    if (n < 2) return n;
    return fib(n - 1) + fib(n - 2);
}

int main(void) {
    printf("5! = %d\n", factorial(5));
    for (int i = 0; i < 8; i++) {
        printf("%d ", fib(i));
    }
    printf("\n");
    return 0;
}`,
  },
  {
    id: 'bubble-sort',
    title: 'Bubble sort',
    blurb: 'Compare neighbours and swap. Follow the array in memory as large values float to the end.',
    source: c`
#include <stdio.h>
#define N 8

void bubble_sort(int a[], int n) {
    for (int end = n - 1; end > 0; end--) {
        int swapped = 0;
        for (int i = 0; i < end; i++) {
            if (a[i] > a[i + 1]) {
                int t = a[i];
                a[i] = a[i + 1];
                a[i + 1] = t;
                swapped = 1;
            }
        }
        if (!swapped) break;       // no swaps means it is already sorted
    }
}

int main(void) {
    int data[N] = {42, 7, 19, 3, 88, 25, 1, 60};
    bubble_sort(data, N);
    for (int i = 0; i < N; i++) printf("%d ", data[i]);
    printf("\n");
    return 0;
}`,
  },
  {
    id: 'linked-list',
    title: 'Linked list: insert and reverse',
    blurb: 'Nodes live on the heap. Reversing the list only turns the arrows around.',
    source: c`
#include <stdio.h>
#include <stdlib.h>

struct Node {
    int value;
    struct Node *next;
};

struct Node *push(struct Node *head, int value) {
    struct Node *node = malloc(sizeof(struct Node));
    node->value = value;
    node->next = head;
    return node;                   // the new node is the new head
}

struct Node *reverse(struct Node *head) {
    struct Node *prev = NULL;
    while (head != NULL) {
        struct Node *next = head->next;   // remember where to go
        head->next = prev;                // turn this arrow around
        prev = head;
        head = next;
    }
    return prev;
}

void print_list(struct Node *n) {
    for (; n; n = n->next) printf("%d -> ", n->value);
    printf("NULL\n");
}

int main(void) {
    struct Node *list = NULL;
    for (int i = 1; i <= 5; i++) list = push(list, i * 10);
    print_list(list);
    list = reverse(list);
    print_list(list);
    while (list) {                 // free every node, saving next first
        struct Node *next = list->next;
        free(list);
        list = next;
    }
    return 0;
}`,
  },
  {
    id: 'bst',
    title: 'Binary search tree',
    blurb: 'Insert with recursion, then walk in order to get sorted output for free.',
    source: c`
#include <stdio.h>
#include <stdlib.h>

typedef struct Tree {
    int key;
    struct Tree *left;
    struct Tree *right;
} Tree;

Tree *insert(Tree *root, int key) {
    if (root == NULL) {
        Tree *leaf = malloc(sizeof(Tree));
        leaf->key = key;
        leaf->left = leaf->right = NULL;
        return leaf;
    }
    if (key < root->key) root->left = insert(root->left, key);
    else if (key > root->key) root->right = insert(root->right, key);
    return root;
}

void in_order(Tree *t) {           // left, node, right
    if (!t) return;
    in_order(t->left);
    printf("%d ", t->key);
    in_order(t->right);
}

int height(Tree *t) {
    if (!t) return 0;
    int l = height(t->left);
    int r = height(t->right);
    return 1 + (l > r ? l : r);
}

int main(void) {
    int keys[] = {50, 30, 70, 20, 40, 60, 80};
    Tree *root = NULL;
    for (int i = 0; i < (int)(sizeof(keys) / sizeof(keys[0])); i++) {
        root = insert(root, keys[i]);
    }
    in_order(root);
    printf("\nheight = %d\n", height(root));
    return 0;
}`,
  },
  {
    id: 'matrix-cache',
    title: 'Row-major or column-major?',
    blurb: 'Same sum, same number of reads, very different cache behaviour. Compare data misses per function.',
    source: c`
#include <stdio.h>
#define N 32

int grid[N][N];                    // 4 KB, stored one row after another

int sum_by_rows(void) {            // neighbours in memory: mostly hits
    int sum = 0;
    for (int r = 0; r < N; r++)
        for (int col = 0; col < N; col++)
            sum += grid[r][col];
    return sum;
}

int sum_by_columns(void) {         // jumps 128 bytes every time: misses
    int sum = 0;
    for (int col = 0; col < N; col++)
        for (int r = 0; r < N; r++)
            sum += grid[r][col];
    return sum;
}

int main(void) {
    for (int r = 0; r < N; r++)
        for (int col = 0; col < N; col++)
            grid[r][col] = r + col;
    printf("by rows:    %d\n", sum_by_rows());
    printf("by columns: %d\n", sum_by_columns());
    return 0;
}`,
  },
  {
    id: 'string-reverse',
    title: 'Reverse a string in place',
    blurb: 'Two pointers walk towards each other, swapping one byte at a time.',
    source: c`
#include <stdio.h>

int length(const char *s) {
    int n = 0;
    while (s[n] != '\0') n++;      // a string ends at the zero byte
    return n;
}

void reverse(char *s) {
    char *left = s;
    char *right = s + length(s) - 1;
    while (left < right) {
        char t = *left;
        *left++ = *right;
        *right-- = t;
    }
}

int main(void) {
    char word[] = "stressed";      // an array we may change, not a literal
    printf("%s -> ", word);
    reverse(word);
    printf("%s\n", word);
    return 0;
}`,
  },
  {
    id: 'overrun',
    title: 'Buffer overrun',
    blurb: 'A loop writes past the end of an array and silently changes the field next door.',
    source: c`
#include <stdio.h>

struct Player {
    char name[8];
    int score;                     // sits right after name in memory
};

int main(void) {
    struct Player p;
    p.score = 100;
    // name has room for 8 bytes, but this copies 9 letters and a zero.
    char *from = "ALEXANDER";
    int i = 0;
    while (from[i]) {
        p.name[i] = from[i];       // i = 8 lands on score
        i++;
    }
    p.name[i] = '\0';
    printf("name  = %s\n", p.name);
    printf("score = %d (it was 100)\n", p.score);
    return 0;
}`,
  },
  {
    id: 'use-after-free',
    title: 'Use after free',
    blurb: 'The pointer still holds the old address, but the block is no longer ours. The machine stops here.',
    source: c`
#include <stdio.h>
#include <stdlib.h>

struct Account {
    int id;
    int balance;
};

int main(void) {
    struct Account *a = malloc(sizeof(struct Account));
    struct Account *alias = a;     // two names for one block
    a->id = 1;
    a->balance = 250;
    printf("balance = %d\n", alias->balance);
    free(a);
    a = NULL;                      // a is safe now, alias is not
    printf("balance = %d\n", alias->balance);
    return 0;
}`,
  },
  {
    id: 'hash-table',
    title: 'Hash table with chaining',
    blurb: 'Keys that land in the same bucket share a linked list. Watch the chains grow.',
    source: c`
#include <stdio.h>
#include <stdlib.h>
#define BUCKETS 5

struct Entry {
    int key;
    int value;
    struct Entry *next;
};

struct Entry *table[BUCKETS];      // globals start as NULL

unsigned hash(int key) {
    return (unsigned)key * 31u % BUCKETS;
}

void put(int key, int value) {
    unsigned b = hash(key);
    for (struct Entry *e = table[b]; e; e = e->next) {
        if (e->key == key) {       // already here: update it
            e->value = value;
            return;
        }
    }
    struct Entry *e = malloc(sizeof(struct Entry));
    e->key = key;
    e->value = value;
    e->next = table[b];
    table[b] = e;
}

int get(int key) {
    for (struct Entry *e = table[hash(key)]; e; e = e->next)
        if (e->key == key) return e->value;
    return -1;
}

int main(void) {
    for (int k = 1; k <= 9; k++) put(k * 3, k * k);
    put(6, 1000);
    printf("get(6)  = %d\n", get(6));
    printf("get(27) = %d\n", get(27));
    printf("get(4)  = %d\n", get(4));
    return 0;
}`,
  },
];
