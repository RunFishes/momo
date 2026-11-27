; 墨墨的 Windows 安装程序里自己加的东西。electron-builder 看到 build/installer.nsh 会自动带上。

; 只给当前用户装，不问「给所有人装还是只给我装」：
; 给所有人装要管理员权限、会装进 Program Files；这个软件一人一份数据，用不着。
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

; 卸载时问一句要不要连写的书和设置一起删，默认不删。
;   书在「文档\墨墨\novels」，设置和 key 在「%APPDATA%\momo」：这两个位置是 src/shared/brand.ts 定的，
;   改的话两边一起改（tests/brand.test.ts 看着）。
; 装新版时安装程序会先悄悄卸掉旧版（isUpdated），那时候不问也不删。
; 静默卸载（/S）时没人能回答，按「否」算（/SD IDNO）。
; 「文档\墨墨」这一层只在空了的时候才删：作者自己往里放的别的东西不动。
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ${If} ${Cmd} `MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "要不要把你写的书和设置也一起删掉？$\r$\n$\r$\n书在「文档\墨墨\novels」里，设置和 key 存在这台电脑上。删了就找不回来。$\r$\n$\r$\n选「否」只卸载程序，书和设置都留着。" /SD IDNO IDYES`
      # 程序的数据永远在当前用户名下（和 electron-builder 自己删数据时的做法一样）
      ${if} $installMode == "all"
        SetShellVarContext current
      ${endif}
      RMDir /r "$DOCUMENTS\墨墨\novels"
      RMDir "$DOCUMENTS\墨墨"
      RMDir /r "$APPDATA\momo"
      ${if} $installMode == "all"
        SetShellVarContext all
      ${endif}
    ${EndIf}
  ${endIf}
!macroend
