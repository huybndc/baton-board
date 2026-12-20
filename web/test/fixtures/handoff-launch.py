import pathlib,tempfile,os,subprocess,signal,time,json,shutil
repo=pathlib.Path(__file__).resolve().parents[3]
root=pathlib.Path(tempfile.mkdtemp(prefix='baton-handoff-ui-'))
(root/'bin').mkdir()
(root/'bin/claude').write_text("#!/usr/bin/python3\nimport sys,termios\nattrs=termios.tcgetattr(sys.stdin);attrs[3]&=~termios.ECHO;termios.tcsetattr(sys.stdin,termios.TCSANOW,attrs)\nif 'WORKER_BUSY' in sys.argv:print('Dựng sơ đồ ôn bài\\nesc to interrupt',flush=True)\nfor line in sys.stdin:\n if 'Bạn là nhạc trưởng mới' in line:print('Đã nhận bàn giao. Giữ các phiên con đang chạy, tiếp tục theo kế hoạch.',flush=True)\n elif 'Baton:' in line:print('Đã nhận kết quả kiểm.',flush=True)\n else:print('Đã nhận tin.',flush=True)\n")
(root/'bin/claude').chmod(0o755)
for account in ['huy','capped1']: (root/account).mkdir()
(root/'baton-policy.json').write_text(json.dumps({'accounts':[{'agent':'claude','id':'huy','label':'Huy','home':str(root/'huy')},{'agent':'claude','id':'capped-2','label':'Capped A','home':str(root/'capped1')}]}))
env={**os.environ,'BATON_HOME':str(root),'BATON_TMUX_SOCKET':'baton-handoff-ui-'+str(os.getpid()),'HOME':str(root),'CLAUDE_CONFIG_DIR':str(root/'default-claude'),'CODEX_HOME':str(root/'codex'),'PATH':str(root/'bin')+':'+os.environ['PATH'],'BATON_API_URL':'http://127.0.0.1:18785'}
pathlib.Path('/tmp/baton-handoff-ui-ids.json').unlink(missing_ok=True)
core=subprocess.Popen(['node',str(repo/'web/test/fixtures/handoff-core.mjs')],env=env)
web=None
try:
 for i in range(100):
  if core.poll() is not None: raise RuntimeError('core failed')
  if pathlib.Path('/tmp/baton-handoff-ui-ids.json').exists():break
  time.sleep(.1)
 web=subprocess.Popen(['node','node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','18786','--strictPort','--configLoader','runner'],cwd=repo/'web',env=env)
 while core.poll() is None and web.poll() is None:time.sleep(.5)
except KeyboardInterrupt:pass
finally:
 for child in [web,core]:
  if child:
   child.terminate()
   try:child.wait(5)
   except subprocess.TimeoutExpired:child.kill();child.wait()
 subprocess.run(['tmux','-L',env['BATON_TMUX_SOCKET'],'kill-server'],capture_output=True)
 pathlib.Path('/tmp/baton-handoff-ui-ids.json').unlink(missing_ok=True)
 shutil.rmtree(root)
