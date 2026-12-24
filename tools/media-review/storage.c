// Compare ways to get many recordings onto one disk. Synthetic: no cameras or
// muxing. Every writer seals one fragment a second and wants it synced within
// SYNC_SECONDS, like a fragmented recorder with an age limit on unsynced footage.
// Usage: storage DIR WRITERS BYTES_PER_SECOND SECONDS SYNC_SECONDS direct|gate|queue LIMIT
//   direct  each writer writes and syncs for itself
//   gate    the same, but only LIMIT syncs run at once
//   queue   LIMIT workers write and sync fragments handed over by the writers
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <semaphore.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <time.h>
#include <unistd.h>

#define CHUNK 32768

typedef struct writer {
    struct writer *next;
    int fd, fragment, taken, synced_until;
    int64_t *sealed;           // When each fragment became complete
    double *readable, *durable; // Seconds from sealing
    bool queued;
} writer_t;

static int writers, seconds, sync_every, limit;
static size_t rate;
static char mode;
static char *media;
static sem_t gate;
static int64_t start;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t ready = PTHREAD_COND_INITIALIZER;
static writer_t *head, **tail = &head;
static int finished;

static int64_t now(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec * 1000000000LL + t.tv_nsec;
}

static void store(writer_t *w, int fragment) {
    for (size_t done = 0; done < rate;) {
        size_t size = rate - done < CHUNK ? rate - done : CHUNK;
        ssize_t count = write(w->fd, media + done, size);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) { perror("write"); exit(1); }
        done += (size_t)count;
    }
    w->readable[fragment] = (double)(now() - w->sealed[fragment]) / 1e9;
}

static void settle(writer_t *w, int fragment) {
    if (fragment + 1 - w->synced_until < sync_every && fragment + 1 < seconds) return;
    if (mode == 'g') while (sem_wait(&gate)) {}
    if (fdatasync(w->fd)) { perror("fdatasync"); exit(1); }
    if (mode == 'g') sem_post(&gate);
    int64_t end = now();
    for (; w->synced_until <= fragment; w->synced_until++)
        w->durable[w->synced_until] = (double)(end - w->sealed[w->synced_until]) / 1e9;
}

static void *worker(void *arg) {
    (void)arg;
    pthread_mutex_lock(&lock);
    for (;;) {
        while (!head && finished < writers) pthread_cond_wait(&ready, &lock);
        writer_t *w = head;
        if (!w) break;
        head = w->next;
        if (!head) tail = &head;
        int fragment = w->taken;
        pthread_mutex_unlock(&lock);
        store(w, fragment);
        settle(w, fragment);
        pthread_mutex_lock(&lock);
        // One job per file at a time keeps its bytes in order.
        if (++w->taken < w->fragment) {
            w->next = NULL;
            *tail = w;
            tail = &w->next;
            pthread_cond_signal(&ready);
        } else {
            w->queued = false;
            if (w->taken == seconds && ++finished == writers) pthread_cond_broadcast(&ready);
        }
    }
    pthread_mutex_unlock(&lock);
    return NULL;
}

static void *record(void *arg) {
    writer_t *w = arg;
    int64_t phase = (int64_t)(w->taken) * 1000000000LL / writers;
    w->taken = 0;
    for (int i = 0; i < seconds; i++) {
        int64_t due = start + phase + (i + 1) * 1000000000LL;
        struct timespec at = {due / 1000000000LL, due % 1000000000LL};
        while (clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &at, NULL) == EINTR) {}
        w->sealed[i] = due;
        if (mode != 'q') {
            store(w, i);
            settle(w, i);
            continue;
        }
        pthread_mutex_lock(&lock);
        w->fragment = i + 1;
        if (!w->queued) {
            w->queued = true;
            w->next = NULL;
            *tail = w;
            tail = &w->next;
            pthread_cond_signal(&ready);
        }
        pthread_mutex_unlock(&lock);
    }
    return NULL;
}

static int ascending(const void *a, const void *b) {
    double x = *(const double *)a, y = *(const double *)b;
    return (x > y) - (x < y);
}

int main(int argc, char **argv) {
    if (argc != 8) return 2;
    writers = atoi(argv[2]);
    rate = strtoul(argv[3], NULL, 10);
    seconds = atoi(argv[4]);
    sync_every = atoi(argv[5]);
    mode = argv[6][0];
    limit = atoi(argv[7]);
    sem_init(&gate, 0, (unsigned)limit);
    media = malloc(rate);
    memset(media, 0x5a, rate);
    size_t total = (size_t)writers * (size_t)seconds;
    double *readable = calloc(total, sizeof(double)), *durable = calloc(total, sizeof(double));
    writer_t *all = calloc((size_t)writers, sizeof(*all));
    pthread_t *threads = calloc((size_t)(writers + limit), sizeof(*threads));
    char path[4096];
    for (int i = 0; i < writers; i++) {
        snprintf(path, sizeof(path), "%s/%s-%d", argv[1], argv[6], i);
        all[i].fd = open(path, O_CREAT | O_TRUNC | O_WRONLY | O_CLOEXEC, 0600);
        if (all[i].fd < 0) { perror("open"); return 1; }
        unlink(path);
        all[i].taken = i; // Spreads the writers over the second.
        all[i].sealed = calloc((size_t)seconds, sizeof(int64_t));
        all[i].readable = readable + (size_t)i * (size_t)seconds;
        all[i].durable = durable + (size_t)i * (size_t)seconds;
    }
    start = now();
    for (int i = 0; i < writers; i++) pthread_create(&threads[i], NULL, record, &all[i]);
    int workers = mode == 'q' ? limit : 0;
    for (int i = 0; i < workers; i++) pthread_create(&threads[writers + i], NULL, worker, NULL);
    for (int i = 0; i < writers + workers; i++) pthread_join(threads[i], NULL);
    double elapsed = (double)(now() - start) / 1e9;
    // The slowest camera shows unfairness that a total would hide.
    double worst = 0, best = 1e9;
    for (int i = 0; i < writers; i++) {
        double sum = 0;
        for (int j = 0; j < seconds; j++) sum += all[i].durable[j];
        if (sum > worst) worst = sum;
        if (sum < best) best = sum;
    }
    qsort(readable, total, sizeof(double), ascending);
    qsort(durable, total, sizeof(double), ascending);
    struct rusage usage;
    getrusage(RUSAGE_SELF, &usage);
    printf("{\"mode\": \"%s\", \"limit\": %d, \"writers\": %d, \"mb_per_s\": %.1f, \"overrun_s\": %.2f, "
           "\"readable_p50_ms\": %.2f, \"readable_p99_ms\": %.1f, \"readable_max_ms\": %.1f, "
           "\"durable_p50_s\": %.2f, \"durable_p99_s\": %.2f, \"durable_max_s\": %.2f, "
           "\"worst_camera_s\": %.2f, \"best_camera_s\": %.2f, \"switches\": %ld}\n",
           argv[6], limit, writers, (double)(rate * total) / 1e6 / elapsed, elapsed - seconds - 1,
           readable[total / 2] * 1e3, readable[total * 99 / 100] * 1e3, readable[total - 1] * 1e3,
           durable[total / 2], durable[total * 99 / 100], durable[total - 1],
           worst / seconds, best / seconds, usage.ru_nvcsw);
    return 0;
}
