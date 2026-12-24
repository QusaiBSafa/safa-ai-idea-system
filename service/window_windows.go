package main

import (
	"os/exec"
	"syscall"
)

// hideWindow stops a console window from flashing up on Windows.
func hideWindow(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
}
