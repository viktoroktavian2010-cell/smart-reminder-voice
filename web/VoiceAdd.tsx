import { useEffect, useRef, useState } from 'react';
import { parseVoice, voiceTask } from '../src/voice.js';
import type { Scheduler } from './useScheduler.js';

const Recognition = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;

const ERRORS: Record<string, string> = {
  'not-allowed': 'Нет доступа к микрофону',
  'no-speech': 'Речь не услышана',
  network: 'Распознаванию нужна сеть',
};

export function VoiceAdd({ s }: { s: Scheduler }) {
  const [listening, setListening] = useState(false);
  const [message, setMessage] = useState('');
  const active = useRef<any>(null);
  const latest = useRef(s);
  latest.current = s;
  useEffect(() => () => active.current?.abort(), []);

  const start = () => {
    const r = new Recognition();
    r.lang = 'ru-RU';
    r.onresult = (e: any) => {
      const heard: string = e.results[0][0].transcript;
      const parsed = parseVoice(heard);
      setMessage(`Услышано: «${heard}»${parsed ? '' : '. Не хватает названия задачи'}`);
      if (parsed) latest.current.run({ type: 'addTask', task: voiceTask(crypto.randomUUID(), parsed) }, 'Задача добавлена');
    };
    r.onerror = (e: any) => setMessage(ERRORS[e.error] ?? `Ошибка распознавания: ${e.error}`);
    r.onend = () => setListening(false);
    active.current = r;
    setMessage('');
    setListening(true);
    r.start();
  };

  return (
    <div className="panel">
      <button className="primary" disabled={!Recognition} onClick={listening ? () => active.current?.stop() : start}>
        {listening ? 'Слушаю… (стоп)' : '🎤 Добавить задачу голосом'}
      </button>
      <small>{Recognition ? 'Например: «купить молоко на 15 минут теги дом покупки»' : 'Этот браузер не поддерживает распознавание речи'}</small>
      <div role="status">{message}</div>
    </div>
  );
}
