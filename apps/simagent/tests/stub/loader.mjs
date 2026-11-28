// node --import 로 child.mjs 의 './world.mjs' 만 스텁으로 바꾼다 (node:module register, 새 의존성 없음).
import { register } from 'node:module';
register('./hooks.mjs', import.meta.url);
