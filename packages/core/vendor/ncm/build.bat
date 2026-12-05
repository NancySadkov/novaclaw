@echo off
rem Builds the standalone NCM reference driver.
rem Usage: build.bat [output-path]   (default: .\ncm.exe)
rem
rem If your toolchain isn't on PATH, set MAKE_PATH.
if "%MAKE_PATH%"=="" set MAKE_PATH=C:\soft\w64devkit\bin
set PATH=%MAKE_PATH%;%PATH%
set OUT=%~1
if "%OUT%"=="" set OUT=.\ncm.exe
rem -D_GNU_SOURCE: ncu_opts.h uses strdup/strndup unconditionally;
rem under -std=c99 those POSIX/GNU extensions are hidden by <string.h>,
rem so the build fails to link without this flag.
set cflags= -O2 -fno-stack-protector -fomit-frame-pointer -fno-exceptions -fno-unwind-tables -fno-ident -Wno-return-type -Wno-pointer-sign -D WINDOWS -D_GNU_SOURCE
gcc %cflags% -s -O2 -I"%~dp0src" "%~dp0src\main.c" -o "%OUT%"
