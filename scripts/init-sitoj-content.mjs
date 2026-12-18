import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { MongoClient } = require('mongodb');

const CONFIG_PATH = process.env.HYDRO_CONFIG_PATH || '/root/.hydro/config.json';
const LOGO_URL = '/sitoj-logo.png?v=20261218';

const OFFICIAL_BULLETIN = `### 欢迎使用绍兴理工学院在线评测系统（SitOJ）

**SitOJ** 是面向绍兴理工学院校内程序设计课程作业、日常算法训练、集训队专题练习与校内程序设计竞赛的统一在线评测平台。

- **常用入口**：[题库训练](/p) ｜ [训练计划](/training) ｜ [校内比赛](/contest) ｜ [课程作业](/homework) ｜ [评测记录](/record)
- **评测语言**：支持 \`C\`、\`C++17\`、\`C++20\`、\`Java\`、\`Python 3\`、\`PyPy 3\`，并支持标准输入输出题、\`testlib\` SPJ 与交互题。
- **账号与进域**：正式选课与校赛名单由任课教师或教练统一同步导入；旁听或低年级同学可在右上角自主注册账号，并凭课程域邀请码加入对应课程域。
- **学术诚信与规范**：请独立完成课程作业与竞赛提交，严禁提交恶意占资源、攻击沙箱或抄袭代码；如遇账号、权限或题目疑问，请联系任课教师或站内管理员。
`;

const OFFICIAL_ABOUT = `# about 关于 {{ name }}

**{{ name }}（绍兴理工学院在线评测系统）** 致力于为全校师生提供稳定、规范、安全高效的程序设计课程实践、算法训练与校内竞赛评测服务。

# contact 联系与反馈

如在使用过程中遇到账号激活、课程进域、题面勘误或评测异常等问题，请联系所在课程任课教师、助教或校内竞赛运维管理员。

# privacy 使用规范与学术诚信

#### 1. 账号与信息说明
- 校内正式学生账号以学号作为唯一主标识；自主注册用户请在个人设置中妥善保管账号凭据。
- 系统仅记录必要的提交代码、评测结果与课程/比赛参与记录，用于教学评价与训练分析。

#### 2. 学术诚信要求
- 课程作业与正式竞赛期间须严格遵守学校学术诚信规定，独立完成编码提交，禁止任何形式的抄袭、代做或共享非公开题解。
- 严禁尝试利用系统漏洞、提交恶意死循环/Fork 炸弹或探测评测沙箱环境，违规者将按学校及课程规定处理。
`;

const OFFICIAL_DISCUSSION_NODES = `探索:
  - pic: qa
    name: 问答
  - pic: share
    name: 分享
  - pic: solution
    name: 题解
SitOJ:
  - pic: hydro
    name: 公告
  - pic: advice
    name: 建议
  - name: 校赛
泛:
  - name: 数学
  - name: 编程
  - name: C
  - name: C++
  - name: Java
  - name: Python
`;

async function main() {
    const cfg = JSON.parse(readFileSync(CONFIG_PATH, 'utf-8'));
    if (!cfg.uri) {
        throw new Error(`未在 ${CONFIG_PATH} 找到 MongoDB uri`);
    }

    const client = await MongoClient.connect(cfg.uri);
    try {
        const db = client.db();
        const systemColl = db.collection('system');
        const domainColl = db.collection('domain');

        const systemUpdates: Array<[string, unknown]> = [
            ['ui-default.nav_logo_dark', LOGO_URL],
            ['server.name', 'SitOJ'],
            ['ui-default.about', OFFICIAL_ABOUT],
            ['discussion.nodes', OFFICIAL_DISCUSSION_NODES],
        ];

        for (const [key, value] of systemUpdates) {
            await systemColl.updateOne(
                { _id: key },
                { $set: { value } },
                { upsert: true },
            );
        }

        const domainResult = await domainColl.updateOne(
            { _id: 'system' },
            {
                $set: {
                    name: 'SitOJ',
                    avatar: `url:${LOGO_URL}`,
                    bulletin: OFFICIAL_BULLETIN,
                },
            },
        );

        console.log('Updated system settings:', systemUpdates.map(([k]) => k).join(', '));
        console.log('Updated system domain:', {
            matched: domainResult.matchedCount,
            modified: domainResult.modifiedCount,
            name: 'SitOJ',
            avatar: `url:${LOGO_URL}`,
        });
    } finally {
        await client.close();
    }
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
