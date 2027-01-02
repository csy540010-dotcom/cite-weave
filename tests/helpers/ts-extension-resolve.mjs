/**
 * Node 原生 TypeScript 类型擦除只接受带扩展名的相对路径；桌面端源码按打包器习惯写无扩展名导入。
 * 这里在解析失败时依次补 .ts / .tsx / /index.ts，仅用于 node --test 直接加载桌面端纯函数模块。
 */
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const CANDIDATES = ['.ts', '.tsx', '/index.ts', '/index.tsx']

export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context)
  } catch (error) {
    if (!specifier.startsWith('.') || !context.parentURL) throw error
    for (const suffix of CANDIDATES) {
      try {
        return await nextResolve(`${specifier}${suffix}`, context)
      } catch {
        // 继续尝试下一个后缀
      }
    }
    throw error
  }
}
