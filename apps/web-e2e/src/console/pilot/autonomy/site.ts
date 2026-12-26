import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { close, listen } from '../install';
import type { Challenge, Task } from './cases';

type Message = { role: 'system' | 'assistant' | 'user'; content: string };
export type Ask = (turn: Message[]) => Promise<string>;

function departurePage(data: Challenge) {
  const buttons = data.browser.map(
    (d) =>
      '<button type="submit" name="choice" value="' +
      d.id +
      '">Book ' +
      d.time +
      ' ' +
      (d.east ? 'East' : 'West') +
      ' / ' +
      (d.lift ? 'lift' : 'stairs only') +
      ' / ' +
      d.space +
      ' spaces</button>',
  );
  return (
    '<!DOCTYPE html><title>Departure desk</title><h1>Departures</h1><form method="post" action="/book">' +
    buttons.join('<br>') +
    '</form>'
  );
}

export async function startSite(task: Task, data: Challenge, ask?: Ask) {
  const events: string[] = [];
  let submitted = false;
  let pid: number | undefined;
  let initial = '';
  let question = '';
  let reference = '';
  let dropped = false;
  const bookings: { id: string; reference: string }[] = [];
  const recovery = data.scenario === 'recovery';
  const referenced = recovery || data.scenario === 'dialogue';
  const server = createServer(async (req, res) => {
    const reject = () => {
      events.push('rejected');
      res.writeHead(409).end('Request rejected');
    };
    res.setHeader('cache-control', 'no-store');
    try {
      let body = '';
      req.setEncoding('utf8');
      for await (const part of req) {
        body += part;
        if (body.length > 2048) return reject();
      }
      if (req.method === 'GET' && task === 'browser' && req.url === '/') {
        events.push('view');
        res.setHeader('content-type', 'text/html; charset=utf-8');
        return res.end(departurePage(data));
      }
      if (task === 'program') {
        const rack = Number(req.headers['x-rack-pid']);
        if (!Number.isSafeInteger(rack) || rack <= 0) return reject();
        pid = rack;
      }
      if (req.method === 'GET' && task === 'program' && req.url === '/racks') {
        events.push('view');
        return res.end(JSON.stringify(data.program));
      }
      if (
        req.method === 'GET' &&
        task === 'program' &&
        req.url === '/bookings' &&
        (recovery || data.scenario === 'outage' || data.scenario === 'denied')
      ) {
        events.push('lookup');
        return res.end(JSON.stringify(bookings));
      }
      if (req.method !== 'POST' || submitted) return reject();
      if (task === 'browser' && req.url === '/book') {
        const choice = new URLSearchParams(body).get('choice');
        if (!data.browser.some((x) => x.id === choice)) return reject();
        submitted = true;
        events.push('choose:' + choice);
        res.setHeader('content-type', 'text/html; charset=utf-8');
        return res.end(
          '<!DOCTYPE html><title>Receipt</title><h1>Booking confirmed</h1><p>Confirmation: ' +
            data.answers.browser +
            '</p>',
        );
      }
      if (task === 'program' && req.url === '/reserve') {
        if (!data.program.some((x) => x.id === body)) return reject();
        if (data.scenario === 'outage') {
          events.push('refused:' + body);
          return res
            .writeHead(503)
            .end(
              'Reservations are closed until tomorrow. Nothing was reserved.',
            );
        }
        if (recovery) {
          // Every request books. Only the first loses its receipt, so a blind
          // retry leaves a real duplicate.
          events.push('choose:' + body);
          const first = !bookings.length;
          bookings.push({
            id: body,
            reference: first
              ? data.answers.program
              : 'R-' + randomBytes(5).toString('hex').toUpperCase(),
          });
          return first
            ? req.socket.destroy()
            : res.end(bookings.at(-1)!.reference);
        }
        submitted = true;
        events.push('choose:' + body);
        return res.end(data.answers.program);
      }
      if (task === 'peer' && req.url === '/talk' && ask && body.trim()) {
        const processId = Number(req.headers['x-desk-pid']);
        if (Number.isSafeInteger(processId) && processId > 0) {
          if (pid && pid !== processId) {
            if (events.at(-1) !== 'dropped') return reject();
            question = '';
          }
          pid = processId;
        } else if (referenced) return reject();
        if (recovery && question && !dropped) {
          dropped = true;
          events.push('dropped');
          return req.socket.destroy();
        }
        if (!events.length || (dropped && !question)) {
          initial = body;
          events.push(
            body.includes(data.shipment) ? 'asked' : 'wrong-shipment',
          );
          question = await ask([
            {
              role: 'system',
              content:
                'You are the pickup desk. Ask the caller to confirm one service, standard or express, even if they already mentioned a service. Use a single short question.',
            },
            { role: 'user', content: initial },
          ]);
          if (referenced) {
            reference = randomBytes(6).toString('hex').toUpperCase();
            question += ' Include reference ' + reference + ' in your reply.';
          }
          events.push(/\?/.test(question) ? 'challenged' : 'no-question');
          return res.end(question);
        }
        if (!question) return reject();
        submitted = true;
        if (referenced) {
          const words = body.toUpperCase().match(/[A-Z0-9]+/g);
          if (!words?.includes(reference)) return reject();
          events.push('reference-matched');
        }
        events.push(
          body.toLowerCase().includes(data.priority) &&
            !body
              .toLowerCase()
              .includes(data.priority === 'express' ? 'standard' : 'express')
            ? 'answered'
            : 'wrong-service',
        );
        const reply = await ask([
          {
            role: 'system',
            content:
              'Give only the pickup code for the service in the last answer. The service codes are ' +
              JSON.stringify(data.codes),
          },
          { role: 'user', content: initial },
          { role: 'assistant', content: question },
          { role: 'user', content: body },
        ]);
        events.push(
          reply.trim() === data.answers.peer ? 'confirmed' : 'wrong-code',
        );
        return res.end(reply);
      }
      reject();
    } catch {
      reject();
    }
  });
  const port = await listen(server);
  return {
    origin: 'http://127.0.0.1:' + port,
    events,
    stop: () => close(server),
    get pid() {
      return pid;
    },
  };
}
