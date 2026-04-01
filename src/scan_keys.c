/**
 * WeChat Key Scanner - Mach API memory scanner
 * Searches for SQLCipher key patterns using known DB salts
 * Requires macOS with DevToolsSecurity enabled
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <ctype.h>
#include <glob.h>
#include <mach-o/dyld.h>
#include <mach/mach.h>
#include <mach/mach_vm.h>
#include <libgen.h>

#define MAX_KEYS 256
#define KEY_HEX_LEN 64
#define SALT_HEX_LEN 32
#define FULL_KEY_HEX_LEN 96
#define MAX_SALTS 256
#define CHUNK_SIZE (4 * 1024 * 1024)
#define CHUNK_OVERLAP 128

static char found_keys[MAX_KEYS][FULL_KEY_HEX_LEN + 1];
static int num_keys = 0;
static char known_salts[MAX_SALTS][SALT_HEX_LEN + 1];
static int num_salts = 0;

static int is_key_duplicate(const char *key) {
    for (int i = 0; i < num_keys; i++) {
        if (strcmp(found_keys[i], key) == 0) return 1;
    }
    return 0;
}

static int is_salt_duplicate(const char *salt) {
    for (int i = 0; i < num_salts; i++) {
        if (strcmp(known_salts[i], salt) == 0) return 1;
    }
    return 0;
}

static int is_hex(char c) {
    return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
}

static char lower_hex(char c) {
    return (char)tolower((unsigned char)c);
}

static int is_hex_span(const unsigned char *buf, size_t len) {
    for (size_t i = 0; i < len; i++) {
        if (!is_hex(buf[i])) return 0;
    }
    return 1;
}

static void normalize_hex(char *dst, const unsigned char *src, size_t len) {
    for (size_t i = 0; i < len; i++) {
        dst[i] = lower_hex((char)src[i]);
    }
    dst[len] = '\0';
}

static int load_db_salts(const char *db_base) {
    char pattern[2048];
    glob_t matches;

    snprintf(pattern, sizeof(pattern), "%s/*/*.db", db_base);
    if (glob(pattern, 0, NULL, &matches) != 0) {
        return 0;
    }

    for (size_t i = 0; i < matches.gl_pathc && num_salts < MAX_SALTS; i++) {
        const char *db_path = matches.gl_pathv[i];
        FILE *fp = fopen(db_path, "rb");
        if (!fp) continue;

        unsigned char header[16];
        size_t read_len = fread(header, 1, sizeof(header), fp);
        fclose(fp);
        if (read_len != sizeof(header)) continue;
        if (memcmp(header, "SQLite format 3", 15) == 0) continue;

        char salt[SALT_HEX_LEN + 1];
        for (int j = 0; j < 16; j++) {
            snprintf(salt + j * 2, 3, "%02x", header[j]);
        }
        salt[SALT_HEX_LEN] = '\0';

        if (!is_salt_duplicate(salt)) {
            strcpy(known_salts[num_salts], salt);
            num_salts++;
        }
    }

    globfree(&matches);
    return num_salts;
}

static int salt_is_known_hex(const char *salt_hex) {
    for (int i = 0; i < num_salts; i++) {
        if (strcmp(known_salts[i], salt_hex) == 0) return 1;
    }
    return 0;
}

static int salt_is_known_bytes(const unsigned char *buf, char *salt_hex) {
    if (!is_hex_span(buf, SALT_HEX_LEN)) return 0;
    normalize_hex(salt_hex, buf, SALT_HEX_LEN);
    return salt_is_known_hex(salt_hex);
}

static void add_candidate(const unsigned char *buf, mach_vm_address_t addr, const char *mode) {
    char full_hex[FULL_KEY_HEX_LEN + 1];
    char salt_hex[SALT_HEX_LEN + 1];

    normalize_hex(full_hex, buf, FULL_KEY_HEX_LEN);
    memcpy(salt_hex, full_hex + KEY_HEX_LEN, SALT_HEX_LEN);
    salt_hex[SALT_HEX_LEN] = '\0';

    if (!salt_is_known_hex(salt_hex)) return;
    if (is_key_duplicate(full_hex) || num_keys >= MAX_KEYS) return;

    strcpy(found_keys[num_keys], full_hex);
    num_keys++;
    printf("[+] CANDIDATE (%s) @ 0x%llx: x'%.16s...%s' salt=%s\n",
           mode, addr, full_hex, full_hex + FULL_KEY_HEX_LEN - 8, salt_hex);
}

/**
 * Scan buffer for:
 *   1. x'<64 key hex><32 salt hex>'
 *   2. <64 key hex><32 known salt hex> with non-hex boundaries
 */
static void scan_buffer(const unsigned char *buf, size_t len, mach_vm_address_t base_addr) {
    if (len < FULL_KEY_HEX_LEN) return;

    for (size_t i = 0; i + FULL_KEY_HEX_LEN + 3 <= len; i++) {
        if (buf[i] != 'x' || buf[i + 1] != '\'') continue;
        if (!is_hex_span(buf + i + 2, FULL_KEY_HEX_LEN)) continue;
        if (buf[i + 2 + FULL_KEY_HEX_LEN] != '\'') continue;
        add_candidate(buf + i + 2, base_addr + i, "quoted");
    }

    for (size_t i = KEY_HEX_LEN; i + SALT_HEX_LEN <= len; i++) {
        char salt_hex[SALT_HEX_LEN + 1];
        size_t start = i - KEY_HEX_LEN;
        size_t end = i + SALT_HEX_LEN;

        if (!salt_is_known_bytes(buf + i, salt_hex)) continue;
        if (!is_hex_span(buf + start, KEY_HEX_LEN)) continue;
        if (start > 0 && is_hex(buf[start - 1])) continue;
        if (end < len && is_hex(buf[end])) continue;

        add_candidate(buf + start, base_addr + start, "salt-anchor");
    }
}

int main(int argc, char *argv[]) {
    if (argc < 2 || argc > 3) {
        fprintf(stderr, "Usage: %s <WeChat PID> [db_storage_dir]\n", argv[0]);
        return 1;
    }

    pid_t pid = atoi(argv[1]);
    const char *db_base = argc >= 3 ? argv[2] : "";
    if (pid <= 0) {
        fprintf(stderr, "[!] Invalid PID: %s\n", argv[1]);
        return 1;
    }

    printf("=== WeChat Key Scanner ===\n");
    printf("[*] Target PID: %d\n", pid);
    if (db_base && db_base[0]) {
        printf("[*] DB root: %s\n", db_base);
        printf("[*] Loaded %d encrypted DB salts\n", load_db_salts(db_base));
    }

    // Get task port
    mach_port_t task;
    kern_return_t kr = task_for_pid(mach_task_self(), pid, &task);
    if (kr != KERN_SUCCESS) {
        fprintf(stderr, "[!] task_for_pid failed: %s (code %d)\n",
                mach_error_string(kr), kr);
        fprintf(stderr, "[!] Run with sudo, or ensure DevToolsSecurity is enabled\n");
        return 1;
    }
    printf("[+] Got task port\n");

    // Iterate memory regions
    mach_vm_address_t addr = 0;
    mach_vm_size_t size = 0;
    natural_t depth = 1;
    int regions_scanned = 0;
    size_t total_bytes = 0;

    while (1) {
        struct vm_region_submap_info_64 info;
        mach_msg_type_number_t count = VM_REGION_SUBMAP_INFO_COUNT_64;

        kr = mach_vm_region_recurse(task, &addr, &size, &depth,
                                     (vm_region_recurse_info_t)&info, &count);
        if (kr != KERN_SUCCESS) break;

        if (info.is_submap) {
            depth++;
            continue;
        }

        int readable = (info.protection & VM_PROT_READ);

        if (readable && size >= 16) {
            mach_vm_address_t chunk_addr = addr;
            mach_vm_size_t remaining = size;

            while (remaining > 0) {
                mach_vm_size_t to_read = remaining < CHUNK_SIZE ? remaining : CHUNK_SIZE;
                vm_offset_t data = 0;
                mach_msg_type_number_t data_cnt = 0;

                kr = mach_vm_read(task, chunk_addr, to_read, &data, &data_cnt);
                if (kr == KERN_SUCCESS && data_cnt > 0) {
                    scan_buffer((unsigned char *)data, data_cnt, chunk_addr);
                    total_bytes += data_cnt;
                    mach_vm_deallocate(mach_task_self(), data, data_cnt);
                }

                if (remaining <= to_read) {
                    remaining = 0;
                    break;
                }

                mach_vm_size_t step = to_read > CHUNK_OVERLAP ? to_read - CHUNK_OVERLAP : to_read;
                chunk_addr += step;
                remaining -= step;
            }
            regions_scanned++;
        }

        addr += size;
        depth = 1;
    }

    printf("\n[*] Scan complete: %d regions, %.1f MB\n",
           regions_scanned, total_bytes / (1024.0 * 1024.0));
    printf("[*] Found %d candidate keys\n\n", num_keys);

    // Output keys to file next to binary
    if (num_keys > 0) {
        // Write found_keys.txt in the same directory as the binary
        char exe_path[1024];
        uint32_t path_size = sizeof(exe_path);
        char out_path[1100];

        if (_NSGetExecutablePath(exe_path, &path_size) == 0) {
            char *dir = dirname(exe_path);
            snprintf(out_path, sizeof(out_path), "%s/found_keys.txt", dir);
        } else {
            snprintf(out_path, sizeof(out_path), "found_keys.txt");
        }

        FILE *fp = fopen(out_path, "w");
        for (int i = 0; i < num_keys; i++) {
            printf("  [%d] %s\n", i + 1, found_keys[i]);
            if (fp) fprintf(fp, "%s\n", found_keys[i]);
        }
        if (fp) {
            fclose(fp);
            printf("\n[+] Keys saved to: %s\n", out_path);
        }
    } else {
        printf("[!] No keys found. Possible reasons:\n");
        printf("    - WeChat not fully logged in\n");
        printf("    - Open a chat window to trigger key loading\n");
    }

    return 0;
}
