"""WASI-native Python 3.14 integration for unkernel (kwwasi + kw_proc)."""
import errno
import os
import sys

try:
    import _kwproc
except ImportError:
    _kwproc = None

# 1. Add Ubuntu 26.04 / ROS 2 system dist-packages (processing .pth files too).
import site as _site
for _p in (
    "/usr/lib/python3/dist-packages",
    "/usr/local/lib/python3.14/dist-packages",
):
    if os.path.isdir(_p):
        _site.addsitedir(_p)

# Expose real guest CPU count so colcon --executor parallel uses all CPUs.
def _kw_cpu_count():
    try:
        with open("/proc/cpuinfo", "r") as _f:
            _n = sum(1 for _l in _f if _l.startswith("processor"))
            if _n > 0:
                return _n
    except OSError:
        pass
    return 4

os.cpu_count = _kw_cpu_count

if _kwproc is not None:
    # 2. Sync wasi-libc cwd with real guest Linux cwd.
    _orig_chdir = os.chdir
    try:
        _real_cwd = _kwproc.getcwd()
        if _real_cwd and _real_cwd != "/":
            _orig_chdir(_real_cwd)
    except OSError:
        pass

    def _kw_getcwd():
        return _kwproc.getcwd()

    def _kw_getcwdb():
        return os.fsencode(_kwproc.getcwd())

    def _kw_chdir(path):
        p = os.fspath(path)
        _kwproc.chdir(p)
        try:
            _orig_chdir(_kwproc.getcwd())
        except OSError:
            pass

    os.getcwd = _kw_getcwd
    os.getcwdb = _kw_getcwdb
    os.chdir = _kw_chdir

    # 3. Expose POSIX process/pipe primitives via _kwproc.
    os.pipe = _kwproc.pipe
    os.waitpid = _kwproc.waitpid
    os.kill = _kwproc.kill
    os.dup = _kwproc.dup
    os.dup2 = lambda fd, fd2, inheritable=True: _kwproc.dup(fd, fd2)
    os.getpid = _kwproc.getpid
    os.getppid = _kwproc.getppid
    if not hasattr(os, "getuid"):
        os.getuid = lambda: 1000
    if not hasattr(os, "geteuid"):
        os.geteuid = lambda: 1000
    if not hasattr(os, "getgid"):
        os.getgid = lambda: 1000
    if not hasattr(os, "getegid"):
        os.getegid = lambda: 1000
    if not hasattr(os, "umask"):
        os.umask = lambda mask: 0o022
    os.chmod = lambda path, mode, **kw: _kwproc.chmod(path, mode | 0o644)
    os.WNOHANG = 1
    os.WUNTRACED = 2

    def _wifexited(status):
        return (status & 0x7F) == 0

    def _wexitstatus(status):
        return (status >> 8) & 0xFF

    def _wifsignaled(status):
        return ((status & 0x7F) + 1) >> 1 > 0

    def _wtermsig(status):
        return status & 0x7F

    def _waitstatus_to_exitcode(status):
        if _wifexited(status):
            return _wexitstatus(status)
        if _wifsignaled(status):
            return -_wtermsig(status)
        raise ValueError(f"invalid wait status: {status}")

    def _wifstopped(status):
        return (status & 0xFF) == 0x7F

    def _wstopsig(status):
        return (status >> 8) & 0xFF

    os.WIFEXITED = _wifexited
    os.WEXITSTATUS = _wexitstatus
    os.WIFSIGNALED = _wifsignaled
    os.WTERMSIG = _wtermsig
    os.WIFSTOPPED = _wifstopped
    os.WSTOPSIG = _wstopsig
    os.waitstatus_to_exitcode = _waitstatus_to_exitcode
    if not hasattr(os, "set_inheritable"):
        os.set_inheritable = lambda fd, inheritable: None
    if not hasattr(os, "get_inheritable"):
        os.get_inheritable = lambda fd: True

    # 4. Patch subprocess.Popen._execute_child to use _kwproc.spawn.
    import subprocess

    subprocess._can_fork_exec = True
    if hasattr(subprocess, "_del_safe"):
        subprocess._del_safe.waitpid = _kwproc.waitpid
        subprocess._del_safe.WNOHANG = os.WNOHANG
        subprocess._del_safe.WIFSTOPPED = _wifstopped
        subprocess._del_safe.WSTOPSIG = _wstopsig
        subprocess._del_safe.waitstatus_to_exitcode = _waitstatus_to_exitcode

    def _kw_execute_child(
        self,
        args,
        executable,
        preexec_fn,
        close_fds,
        pass_fds,
        cwd,
        env,
        startupinfo,
        creationflags,
        shell,
        p2cread,
        p2cwrite,
        c2pread,
        c2pwrite,
        errread,
        errwrite,
        restore_signals,
        gid,
        gids,
        uid,
        umask,
        start_new_session,
        process_group,
    ):
        if isinstance(args, (str, bytes)):
            args = [args]
        elif isinstance(args, os.PathLike):
            args = [os.fspath(args)]
        else:
            args = list(args)

        if shell:
            args = ["/bin/sh", "-c"] + args
            if executable:
                args[0] = os.fspath(executable)

        orig_executable = executable
        if executable is None:
            executable = args[0]
        executable = os.fspath(executable)
        argv = [os.fspath(a) for a in args]

        env_list = None
        if env is not None:
            env_list = [f"{os.fsdecode(k)}={os.fsdecode(v)}" for k, v in env.items()]

        cwd_str = os.fsdecode(os.fspath(cwd)) if cwd is not None else ""

        fd_actions = []
        # Map child stdin/stdout/stderr
        if p2cread != -1:
            fd_actions.append((0, p2cread, 0))
        if c2pwrite != -1:
            fd_actions.append((0, c2pwrite, 1))
        if errwrite != -1:
            fd_actions.append((0, errwrite, 2))
        for pfd in pass_fds:
            fd_actions.append((0, pfd, pfd))

        # flags: bit 0 = use_path (execvp), bit 1 = close_other_fds
        use_path = 0 if (os.sep in executable or orig_executable is not None and os.sep in os.fspath(orig_executable)) else 1
        flags = use_path | (2 if close_fds else 0)

        try:
            self.pid = _kwproc.spawn(executable, argv, env_list, cwd_str, fd_actions, flags)
            self._child_created = True
        finally:
            self._close_pipe_fds(p2cread, p2cwrite, c2pread, c2pwrite, errread, errwrite)

    subprocess.Popen._execute_child = _kw_execute_child

    def _kw_system(cmd):
        return subprocess.call(cmd, shell=True)

    os.system = _kw_system

    # 5. Patch asyncio self-pipe (no socketpair on WASI) + subprocesses for colcon.
    import asyncio
    import asyncio.selector_events as _ase
    import select

    class _PipeSock:
        def __init__(self, fd):
            self._fd = fd
            try:
                os.set_blocking(fd, False)
            except OSError:
                pass

        def fileno(self):
            return self._fd

        def setblocking(self, flag):
            try:
                os.set_blocking(self._fd, flag)
            except OSError:
                pass

        def recv(self, n):
            return os.read(self._fd, n)

        def send(self, data):
            return os.write(self._fd, data)

        def close(self):
            if self._fd >= 0:
                fd, self._fd = self._fd, -1
                try:
                    os.close(fd)
                except OSError:
                    pass

    def _kw_make_self_pipe(self):
        rfd, wfd = _kwproc.pipe(0)
        self._ssock = _PipeSock(rfd)
        self._csock = _PipeSock(wfd)
        self._internal_fds += 1
        self._add_reader(self._ssock.fileno(), self._read_from_self)

    _ase.BaseSelectorEventLoop._make_self_pipe = _kw_make_self_pipe

    class _KwAsyncProcess:
        def __init__(self, popen, loop):
            self._popen = popen
            self._loop = loop
            self.pid = popen.pid
            self.returncode = None
            self.stdin = None
            self.stdout = None
            self.stderr = None
            if popen.stdout is not None:
                self.stdout = asyncio.StreamReader(limit=2**20, loop=loop)
            if popen.stderr is not None:
                self.stderr = asyncio.StreamReader(limit=2**20, loop=loop)
            self._pump_task = loop.create_task(self._pump())

        async def _pump(self):
            fds = {}
            if self._popen.stdout is not None:
                fd = self._popen.stdout.fileno()
                try:
                    os.set_blocking(fd, False)
                except OSError:
                    pass
                fds[fd] = (self._popen.stdout, self.stdout)
            if self._popen.stderr is not None:
                fd = self._popen.stderr.fileno()
                try:
                    os.set_blocking(fd, False)
                except OSError:
                    pass
                fds[fd] = (self._popen.stderr, self.stderr)

            while fds or self.returncode is None:
                if fds:
                    try:
                        rlist, _, _ = select.select(list(fds.keys()), [], [], 0.01)
                    except OSError:
                        rlist = list(fds.keys())
                    for fd in rlist:
                        fobj, reader = fds[fd]
                        try:
                            data = os.read(fd, 65536)
                        except BlockingIOError:
                            continue
                        except OSError:
                            data = b""
                        if data:
                            reader.feed_data(data)
                        else:
                            reader.feed_eof()
                            fobj.close()
                            del fds[fd]
                if self.returncode is None:
                    rc = self._popen.poll()
                    if rc is not None:
                        self.returncode = rc
                if fds or self.returncode is None:
                    await asyncio.sleep(0.005)

        async def wait(self):
            await self._pump_task
            if self.returncode is None:
                self.returncode = self._popen.wait()
            return self.returncode

        async def communicate(self, input=None):
            if input is not None and self._popen.stdin is not None:
                self._popen.stdin.write(input)
                self._popen.stdin.close()
            await self._pump_task
            out = await self.stdout.read() if self.stdout is not None else None
            err = await self.stderr.read() if self.stderr is not None else None
            await self.wait()
            return out, err

        def terminate(self):
            self._popen.terminate()

        def kill(self):
            self._popen.kill()

        def send_signal(self, sig):
            self._popen.send_signal(sig)

    async def _kw_create_subprocess_exec(
        program, *args, stdin=None, stdout=None, stderr=None, limit=None, **kwds
    ):
        loop = asyncio.get_running_loop()
        popen = subprocess.Popen(
            [program, *args], stdin=stdin, stdout=stdout, stderr=stderr, **kwds
        )
        return _KwAsyncProcess(popen, loop)

    async def _kw_create_subprocess_shell(
        cmd, stdin=None, stdout=None, stderr=None, limit=None, **kwds
    ):
        loop = asyncio.get_running_loop()
        popen = subprocess.Popen(
            cmd, shell=True, stdin=stdin, stdout=stdout, stderr=stderr, **kwds
        )
        return _KwAsyncProcess(popen, loop)

    asyncio.create_subprocess_exec = _kw_create_subprocess_exec
    asyncio.create_subprocess_shell = _kw_create_subprocess_shell

    # Set sys.platform = "linux" AFTER importing subprocess/asyncio so Ubuntu/Debian-patched
    # packages (setuptools, colcon, platformdirs) take their standard Linux code paths.
    sys.platform = "linux"

    # Ubuntu/Debian-patched setuptools expects 'deb_system' in sysconfig schemes
    # and install.install_layout on distutils install command.
    import sysconfig as _sysconfig
    if "deb_system" not in _sysconfig._INSTALL_SCHEMES:
        _sysconfig._INSTALL_SCHEMES["deb_system"] = dict(_sysconfig._INSTALL_SCHEMES["posix_prefix"])
    import builtins as _builtins
    import importlib as _importlib
    _orig_import = _builtins.__import__
    _orig_import_module = _importlib.import_module
    _install_patched = False

    def _maybe_patch_install():
        for _mod_name in (
            "setuptools._distutils.command.install",
            "setuptools.command.install",
            "distutils.command.install",
        ):
            _m = sys.modules.get(_mod_name)
            if _m is not None:
                _inst = getattr(_m, "install", None)
                if _inst is not None:
                    if not hasattr(_inst, "install_layout"):
                        _inst.install_layout = None
                    if not hasattr(_inst, "prefix_option"):
                        _inst.prefix_option = None
        for _bs_name in (
            "setuptools._distutils.command.build_scripts",
            "distutils.command.build_scripts",
        ):
            _bs = sys.modules.get(_bs_name)
            if _bs is not None:
                _cls = getattr(_bs, "build_scripts", None)
                if _cls is not None and not getattr(_cls, "_kw_shebang_patched", False):
                    _orig_fin = _cls.finalize_options
                    def _fin(self, _o=_orig_fin):
                        _o(self)
                        if self.executable and "wasi-python" in str(self.executable):
                            self.executable = "/usr/bin/python3"
                    _cls.finalize_options = _fin
                    _cls._kw_shebang_patched = True

    def _kw_import(name, globals=None, locals=None, fromlist=(), level=0):
        mod = _orig_import(name, globals, locals, fromlist, level)
        _maybe_patch_install()
        return mod

    def _kw_import_module(name, package=None):
        mod = _orig_import_module(name, package)
        _maybe_patch_install()
        return mod

    _builtins.__import__ = _kw_import
    _importlib.import_module = _kw_import_module
