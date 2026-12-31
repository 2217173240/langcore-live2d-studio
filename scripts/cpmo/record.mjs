// Private test-only screen recording of the live pet. No microphone or system audio.
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export async function record(page, out) {
  const session = await page.context().newCDPSession(page);
  const frames = [];
  const dir = join(out, 'frames');
  mkdirSync(dir);
  await page.evaluate(() => {
    const caption = document.createElement('aside');
    caption.style.cssText = 'position:fixed;top:12px;left:14px;right:14px;color:#142744;font:14px/1.6 system-ui;pointer-events:none;z-index:9999;background:white;border-bottom:1px solid #d1def1;padding:10px';
    const heading = document.createElement('strong');
    heading.textContent = '语核酱  /  Yuhe-chan     ·     CPM-o Desktop';
    heading.style.cssText = 'font-size:18px;color:#2454a5';
    const description = document.createElement('div');
    description.textContent = 'Misakago   ·   CC BY-NC-ND 4.0   ·   仅供私下评估';
    const detail = document.createElement('div');
    detail.style.cssText = 'margin-top:7px;font-size:15px;white-space:pre;font-variant-numeric:tabular-nums';
    const note = document.createElement('small');
    note.textContent = '真实后端与渲染  /  模型及音频输入为测试信号  /  静音录屏';
    caption.append(heading,description,detail,note);
    document.body.append(caption);
    window.stopDiagnostics = () => { clearInterval(timer); caption.remove(); };
    let cutGeneration, cutUntil = 0;
    const timer = setInterval(() => {
      const s = window.inspectBody?.();
      if (!s) return;
      const {body,driver,playout} = s;
      if (playout?.cut && playout.generation !== cutGeneration) {
        cutGeneration = playout.generation;
        cutUntil = performance.now() + 1400;
      }
      const voice = playout?.cut && performance.now() < cutUntil ? '已打断' : body.playing ? '播放中' : body.active ? '聆听' : '待机';
      const activity = [s.focused && '共注视',driver.gestureActive && '手势',
        driver.performanceActive && '表情', s.yielding && '指针跟随'].filter(Boolean).join('  ·  ') || '自然动作';
      detail.textContent = [
        '语音  '+voice+'     已播 '+((playout?.playedMs ?? 0)/1000).toFixed(2)+' s     RMS '+s.rms.toFixed(3),
        '身体  '+activity+'     嘴型 '+s.params.ParamMouthOpenY.toFixed(2),
        '后台  '+body.running+' 项进行中    '+(body.pendingPermission?'等待授权':({done:'收到完成回执',failed:'已收到模拟失败回执',cancelled:'指定任务已取消'})[body.result] || ''),
      ].join('\n');
    },100);
  });
  session.on('Page.screencastFrame', ({data, metadata, sessionId}) => {
    void session.send('Page.screencastFrameAck',{sessionId}).catch(()=>{});
    const name = frames.length+'.jpg';
    writeFileSync(join(dir,name),Buffer.from(data,'base64'));
    frames.push({name,time:metadata.timestamp});
  });
  await session.send('Page.startScreencast',{format:'jpeg',quality:94});
  return async () => {
    await session.send('Page.stopScreencast');
    await page.evaluate(()=>window.stopDiagnostics());
    writeFileSync(join(dir,'frames.txt'),frames.map(({name,time},i) =>
      'file '+name+'\nduration '+Math.max(.01,(frames[i+1]?.time ?? time+.4)-time)).join('\n'));
    execFileSync('ffmpeg',['-loglevel','error','-f','concat','-i','frames.txt','-vf','fps=24',
      '-pix_fmt','yuv420p','-c:v','libx264','-threads','2','-crf','17','-movflags','+faststart',
      join(out,'Yuhe-CPMo-private.mp4')],{cwd:dir});
  };
}
