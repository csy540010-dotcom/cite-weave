/**
 * PubScholar 签名密钥外置配置（仅主进程）。
 *
 * 背景：签名密钥原先硬编码在源码中（来自上游逆向常量），公开仓库不得包含该凭据。
 * 现改为由运行环境/用户配置提供，源码不再包含任何密钥：
 *   1) 环境变量 CITEWEAVE_PUBSCHOLAR_SIGNATURE_SECRET（优先级最高）
 *   2) userData/pubscholar-config.json → { "signatureSecret": "..." }（用户自填）
 * 未配置时 PubScholar 来源跳过并给出诊断，其余中文源与 AI 兜底照常工作。
 * 完整密钥只在主进程内交给请求签名函数，渲染层只能拿到「已配置/未配置」状态与掩码。
 */
import { app } from 'electron'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import {
  configurePubScholarSignatureSecret,
  getPubScholarSignatureSecret,
  isPubScholarConfigured
} from './providers/chinese/pubScholarProvider'

const CONFIG_FILE = 'pubscholar-config.json'
const SECRET_ENV = 'CITEWEAVE_PUBSCHOLAR_SIGNATURE_SECRET'

export type PubScholarSecretStatus = {
  configured: boolean
  /** 生效来源：环境变量 / 用户配置文件 / 未配置。 */
  source: 'env' | 'config' | 'none'
  masked: string
}

function configPath(): string {
  return join(app.getPath('userData'), CONFIG_FILE)
}

function readConfigSecret(): string {
  try {
    const path = configPath()
    if (!existsSync(path)) return ''
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { signatureSecret?: unknown }
    return typeof parsed?.signatureSecret === 'string' ? parsed.signatureSecret.trim() : ''
  } catch {
    return ''
  }
}

function maskSecret(secret: string): string {
  if (!secret) return ''
  if (secret.length <= 6) return '****'
  return `${secret.slice(0, 3)}****${secret.slice(-2)}`
}

/** 启动时调用：从环境变量或 userData 配置文件装载签名密钥（不写日志、不落明文）。 */
export function loadPubScholarSignatureSecret(): PubScholarSecretStatus {
  const envSecret = (process.env[SECRET_ENV] ?? '').trim()
  // 环境变量优先；否则使用 userData 用户配置。
  configurePubScholarSignatureSecret(envSecret || readConfigSecret())
  return getPubScholarSecretStatus()
}

export function getPubScholarSecretStatus(): PubScholarSecretStatus {
  const secret = getPubScholarSignatureSecret()
  const envSecret = (process.env[SECRET_ENV] ?? '').trim()
  return {
    configured: isPubScholarConfigured(),
    source: !secret ? 'none' : envSecret && envSecret === secret ? 'env' : 'config',
    masked: maskSecret(secret)
  }
}
