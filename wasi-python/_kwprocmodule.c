#define PY_SSIZE_T_CLEAN
#include <Python.h>
#include <errno.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

__attribute__((import_module("kw_proc"), import_name("pipe")))
extern int kw_pipe(int flags, int *out_fds);

__attribute__((import_module("kw_proc"), import_name("spawn")))
extern int kw_spawn(const void *req, uint32_t req_len, int *out_pid);

__attribute__((import_module("kw_proc"), import_name("waitpid")))
extern int kw_waitpid(int pid, int opts, int *out_pid, int *out_status);

__attribute__((import_module("kw_proc"), import_name("kill")))
extern int kw_kill(int pid, int sig);

__attribute__((import_module("kw_proc"), import_name("dup")))
extern int kw_dup(int oldfd, int newfd, int *out_fd);

__attribute__((import_module("kw_proc"), import_name("getpid")))
extern int kw_getpid(int *out_pid, int *out_ppid);

__attribute__((import_module("kw_proc"), import_name("getcwd")))
extern int kw_getcwd(char *buf, uint32_t len, uint32_t *used);

__attribute__((import_module("kw_proc"), import_name("chdir")))
extern int kw_chdir(const char *path, uint32_t plen);

__attribute__((import_module("kw_proc"), import_name("chmod")))
extern int kw_chmod(const char *path, uint32_t plen, uint32_t mode);

static PyObject *set_kw_err(int err) {
    errno = err;
    return PyErr_SetFromErrno(PyExc_OSError);
}

static PyObject *py_pipe(PyObject *self, PyObject *args) {
    int flags = 0;
    if (!PyArg_ParseTuple(args, "|i", &flags))
        return NULL;
    int fds[2] = {-1, -1};
    int err = kw_pipe(flags, fds);
    if (err)
        return set_kw_err(err);
    return Py_BuildValue("(ii)", fds[0], fds[1]);
}

typedef struct {
    uint8_t *p;
    size_t len, cap;
} Buf;

static int buf_grow(Buf *b, size_t add) {
    if (b->len + add <= b->cap)
        return 0;
    size_t ncap = b->cap ? b->cap * 2 : 1024;
    while (ncap < b->len + add)
        ncap *= 2;
    uint8_t *np = realloc(b->p, ncap);
    if (!np) {
        PyErr_NoMemory();
        return -1;
    }
    b->p = np;
    b->cap = ncap;
    return 0;
}

static int buf_u32(Buf *b, uint32_t v) {
    if (buf_grow(b, 4) < 0) return -1;
    memcpy(b->p + b->len, &v, 4);
    b->len += 4;
    return 0;
}

static int buf_str(Buf *b, const char *s, Py_ssize_t n) {
    if (buf_u32(b, (uint32_t)n) < 0) return -1;
    if (buf_grow(b, (size_t)n) < 0) return -1;
    memcpy(b->p + b->len, s, (size_t)n);
    b->len += (size_t)n;
    return 0;
}

static int buf_py_fsstr(Buf *b, PyObject *obj) {
    PyObject *bytes = PyOS_FSPath(obj);
    if (!bytes) return -1;
    if (PyUnicode_Check(bytes)) {
        PyObject *enc = PyUnicode_EncodeFSDefault(bytes);
        Py_DECREF(bytes);
        if (!enc) return -1;
        bytes = enc;
    } else if (!PyBytes_Check(bytes)) {
        Py_DECREF(bytes);
        PyErr_SetString(PyExc_TypeError, "expected str or bytes");
        return -1;
    }
    int rc = buf_str(b, PyBytes_AS_STRING(bytes), PyBytes_GET_SIZE(bytes));
    Py_DECREF(bytes);
    return rc;
}

/*
 * spawn(path, argv, env=None, cwd="", fd_actions=(), flags=3) -> pid
 *   flags: bit 0 = use_path (execvp), bit 1 = close_other_fds
 *   fd_actions: sequence of (action, fd1, fd2); action 0 = dup2(fd1, fd2), 1 = close(fd1)
 */
static PyObject *py_spawn(PyObject *self, PyObject *args) {
    PyObject *path_obj, *argv_obj, *env_obj = Py_None, *cwd_obj = NULL, *fds_obj = NULL;
    unsigned int flags = 3;
    if (!PyArg_ParseTuple(args, "OO|OOOI", &path_obj, &argv_obj, &env_obj, &cwd_obj, &fds_obj, &flags))
        return NULL;

    Buf b = {0};
    PyObject *argv_seq = NULL, *env_seq = NULL, *fds_seq = NULL;
    PyObject *ret = NULL;

    if (buf_u32(&b, flags) < 0) goto out;
    if (buf_py_fsstr(&b, path_obj) < 0) goto out;
    if (cwd_obj && cwd_obj != Py_None) {
        if (buf_py_fsstr(&b, cwd_obj) < 0) goto out;
    } else {
        if (buf_str(&b, "", 0) < 0) goto out;
    }

    argv_seq = PySequence_Fast(argv_obj, "argv must be a sequence");
    if (!argv_seq) goto out;
    Py_ssize_t argc = PySequence_Fast_GET_SIZE(argv_seq);
    if (buf_u32(&b, (uint32_t)argc) < 0) goto out;
    for (Py_ssize_t i = 0; i < argc; i++) {
        if (buf_py_fsstr(&b, PySequence_Fast_GET_ITEM(argv_seq, i)) < 0) goto out;
    }

    if (env_obj == Py_None) {
        if (buf_u32(&b, 0xffffffffu) < 0) goto out;
    } else {
        env_seq = PySequence_Fast(env_obj, "env must be a sequence of KEY=VAL strings");
        if (!env_seq) goto out;
        Py_ssize_t envc = PySequence_Fast_GET_SIZE(env_seq);
        if (buf_u32(&b, (uint32_t)envc) < 0) goto out;
        for (Py_ssize_t i = 0; i < envc; i++) {
            if (buf_py_fsstr(&b, PySequence_Fast_GET_ITEM(env_seq, i)) < 0) goto out;
        }
    }

    if (fds_obj && fds_obj != Py_None) {
        fds_seq = PySequence_Fast(fds_obj, "fd_actions must be a sequence");
        if (!fds_seq) goto out;
        Py_ssize_t nfd = PySequence_Fast_GET_SIZE(fds_seq);
        if (buf_u32(&b, (uint32_t)nfd) < 0) goto out;
        for (Py_ssize_t i = 0; i < nfd; i++) {
            unsigned int act = 0, fd1 = 0, fd2 = 0;
            if (!PyArg_ParseTuple(PySequence_Fast_GET_ITEM(fds_seq, i), "III", &act, &fd1, &fd2))
                goto out;
            if (buf_u32(&b, act) < 0 || buf_u32(&b, fd1) < 0 || buf_u32(&b, fd2) < 0)
                goto out;
        }
    } else {
        if (buf_u32(&b, 0) < 0) goto out;
    }

    int pid = 0;
    int err = kw_spawn(b.p, (uint32_t)b.len, &pid);
    if (err) {
        set_kw_err(err);
        goto out;
    }
    ret = PyLong_FromLong(pid);

out:
    Py_XDECREF(argv_seq);
    Py_XDECREF(env_seq);
    Py_XDECREF(fds_seq);
    free(b.p);
    return ret;
}

static PyObject *py_waitpid(PyObject *self, PyObject *args) {
    int pid, opts = 0;
    if (!PyArg_ParseTuple(args, "i|i", &pid, &opts))
        return NULL;
    int rpid = 0, status = 0;
    int err = kw_waitpid(pid, opts, &rpid, &status);
    if (err)
        return set_kw_err(err);
    return Py_BuildValue("(ii)", rpid, status);
}

static PyObject *py_kill(PyObject *self, PyObject *args) {
    int pid, sig;
    if (!PyArg_ParseTuple(args, "ii", &pid, &sig))
        return NULL;
    int err = kw_kill(pid, sig);
    if (err)
        return set_kw_err(err);
    Py_RETURN_NONE;
}

static PyObject *py_dup(PyObject *self, PyObject *args) {
    int oldfd, newfd = -1;
    if (!PyArg_ParseTuple(args, "i|i", &oldfd, &newfd))
        return NULL;
    int out = -1;
    int err = kw_dup(oldfd, newfd, &out);
    if (err)
        return set_kw_err(err);
    return PyLong_FromLong(out);
}

static PyObject *py_getpid(PyObject *self, PyObject *Py_UNUSED(args)) {
    int pid = 0, ppid = 0;
    int err = kw_getpid(&pid, &ppid);
    if (err)
        return set_kw_err(err);
    return PyLong_FromLong(pid);
}

static PyObject *py_getppid(PyObject *self, PyObject *Py_UNUSED(args)) {
    int pid = 0, ppid = 0;
    int err = kw_getpid(&pid, &ppid);
    if (err)
        return set_kw_err(err);
    return PyLong_FromLong(ppid);
}

static PyObject *py_getcwd(PyObject *self, PyObject *Py_UNUSED(args)) {
    char buf[4096];
    uint32_t used = 0;
    int err = kw_getcwd(buf, sizeof(buf), &used);
    if (err)
        return set_kw_err(err);
    return PyUnicode_DecodeFSDefaultAndSize(buf, (Py_ssize_t)used);
}

static PyObject *py_chdir(PyObject *self, PyObject *args) {
    PyObject *path_obj;
    if (!PyArg_ParseTuple(args, "O", &path_obj))
        return NULL;
    PyObject *bytes = PyOS_FSPath(path_obj);
    if (!bytes) return NULL;
    if (PyUnicode_Check(bytes)) {
        PyObject *enc = PyUnicode_EncodeFSDefault(bytes);
        Py_DECREF(bytes);
        if (!enc) return NULL;
        bytes = enc;
    }
    int err = kw_chdir(PyBytes_AS_STRING(bytes), (uint32_t)PyBytes_GET_SIZE(bytes));
    Py_DECREF(bytes);
    if (err)
        return set_kw_err(err);
    Py_RETURN_NONE;
}

static PyObject *py_chmod(PyObject *self, PyObject *args) {
    PyObject *path_obj;
    unsigned int mode = 0;
    if (!PyArg_ParseTuple(args, "OI", &path_obj, &mode))
        return NULL;
    PyObject *bytes = PyOS_FSPath(path_obj);
    if (!bytes) return NULL;
    if (PyUnicode_Check(bytes)) {
        PyObject *enc = PyUnicode_EncodeFSDefault(bytes);
        Py_DECREF(bytes);
        if (!enc) return NULL;
        bytes = enc;
    }
    int err = kw_chmod(PyBytes_AS_STRING(bytes), (uint32_t)PyBytes_GET_SIZE(bytes), mode);
    Py_DECREF(bytes);
    if (err)
        return set_kw_err(err);
    Py_RETURN_NONE;
}

static PyMethodDef kwproc_methods[] = {
    {"pipe", py_pipe, METH_VARARGS, "Create a pipe on the guest Linux kernel."},
    {"spawn", py_spawn, METH_VARARGS, "Spawn a child process on the guest Linux kernel."},
    {"waitpid", py_waitpid, METH_VARARGS, "Wait for a child process."},
    {"kill", py_kill, METH_VARARGS, "Send a signal to a process."},
    {"dup", py_dup, METH_VARARGS, "Duplicate a file descriptor."},
    {"getpid", py_getpid, METH_NOARGS, "Return guest process id."},
    {"getppid", py_getppid, METH_NOARGS, "Return guest parent process id."},
    {"getcwd", py_getcwd, METH_NOARGS, "Return real guest cwd."},
    {"chdir", py_chdir, METH_VARARGS, "Change real guest cwd."},
    {"chmod", py_chmod, METH_VARARGS, "Change file mode on guest."},
    {NULL, NULL, 0, NULL}
};

static struct PyModuleDef kwprocmodule = {
    PyModuleDef_HEAD_INIT,
    "_kwproc",
    "unkernel kwwasi subprocess bridge",
    -1,
    kwproc_methods
};

PyMODINIT_FUNC PyInit__kwproc(void) {
    return PyModule_Create(&kwprocmodule);
}
