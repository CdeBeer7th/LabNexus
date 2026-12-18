import { Link } from "react-router-dom";
import { Separator } from "@/components/ui/separator";
import { Article, Ext, Section } from "./shared";

const EulaChinese = () => {
    return (
        <Article>
            <div className="text-center">
                <h2 className="mb-2 text-3xl font-bold">最终用户许可协议</h2>
                <p className="text-muted-foreground">
                    LabNexus — labnexus.space · 自 2026 年 8 月 6 日起生效
                </p>
            </div>

            <p className="italic">
                说明：本文为非官方翻译，仅供参考。本协议唯一具有法律约束力的版本为英文版。
            </p>

            <p>
                本最终用户许可协议（&ldquo;<strong>本协议</strong>&rdquo;）是您（&ldquo;
                <strong>您</strong>&rdquo;或&ldquo;<strong>最终用户</strong>&rdquo;）与
                LabNexus 实验室信息管理服务的运营者 Coenraad de Beer（&ldquo;
                <strong>作者</strong>&rdquo;、&ldquo;<strong>我们</strong>&rdquo;）之间具有
                约束力的协议。注册账户、登录或以其他方式使用本服务，即表示您确认已阅读、
                理解本协议并同意受其约束。如果您不同意，请勿使用本服务。
            </p>

            <Separator />

            <Section n={1} title="定义">
                <ul className="ml-4 flex list-disc flex-col gap-1.5">
                    <li>
                        <strong>&ldquo;服务&rdquo;</strong> — 托管的 LabNexus 应用程序以及从{" "}
                        <strong>labnexus.space</strong> 和 <strong>labnexus.africa</strong>{" "}
                        域名提供的所有资源，包括其全部子域名、API、邮件基础设施及支持系统。
                    </li>
                    <li>
                        <strong>&ldquo;软件&rdquo;</strong> — LabNexus 源代码，发布于其源代码
                        仓库，并根据 BSD 3 条款许可证（随源代码分发的 &ldquo;LICENSE&rdquo;
                        文件）单独授权。
                    </li>
                    <li>
                        <strong>&ldquo;用户内容&rdquo;</strong> — 您上传到本服务或在本服务上
                        创建的数据、文件、文档（包括 EnzymeML 文档）及其他材料。
                    </li>
                </ul>
            </Section>

            <Section n={2} title="服务使用许可的授予">
                <p>
                    在遵守本协议的前提下，作者授予您一项有限的、个人的、可撤销的、非独占的、
                    不可转让的许可，允许您为合法的科研、教育和实验室数据管理目的访问和使用
                    本服务。不授予任何其他权利。本许可不允许转售本服务、以代理服务形式向第三
                    方提供本服务，也不允许任何规避访问控制或配额的使用。
                </p>
            </Section>

            <Section n={3} title="本服务不在源代码许可证范围内">
                <p>
                    本软件的源代码根据 <strong>BSD 3 条款许可证</strong>发布。该许可证仅适用于
                    源代码。
                    <strong>
                        本服务 — labnexus.space 和 labnexus.africa 域名、其背后的基础设施以及
                        托管在其上的所有数据 — 均被明确排除在源代码许可证之外
                    </strong>
                    ，并仅受本协议约束。BSD 3 条款许可证允许在其条件下（保留版权声明和免责
                    声明，且不得使用作者名义进行背书）重用和再分发代码，但绝不授予访问、抓取
                    或干扰托管服务的任何权利，也不授予使用 &ldquo;LabNexus&rdquo; 名称或品牌
                    的权利。
                </p>
            </Section>

            <Section n={4} title="账户与安全">
                <ul className="ml-4 flex list-disc flex-col gap-1.5">
                    <li>
                        您必须提供准确的注册信息并对您的凭据保密。您对账户下的所有活动负责。
                    </li>
                    <li>
                        如果您怀疑您的账户被未经授权使用，必须立即通过{" "}
                        <Ext href="mailto:support@mail.labnexus.africa">
                            support@mail.labnexus.africa
                        </Ext>{" "}
                        通知我们。
                    </li>
                    <li>
                        我们可能要求多因素认证、CAPTCHA 验证或会话重新验证，作为继续访问的
                        条件。
                    </li>
                </ul>
            </Section>

            <Section n={5} title="用户内容与研究数据">
                <p>
                    您保留对用户内容的所有权利。您授予作者一项有限许可，仅在运营本服务所必需
                    的范围内（包括您发起的工作区共享）存储、处理、传输和展示用户内容。您保证
                    您的用户内容不侵犯任何第三方的权利，且不包含您无权处理的个人信息。
                </p>
            </Section>

            <Section n={6} title="可接受使用 — 禁止抓取与未经授权的访问">
                <p>
                    在本服务及其任何域名和子域名上或针对它们实施以下行为均被
                    <strong>严格禁止</strong>：
                </p>
                <ul className="ml-4 flex list-disc flex-col gap-1.5">
                    <li>
                        运行<strong>抓取程序、爬虫、采集器、蜘蛛、机器人</strong>或任何其他
                        自动化手段访问或提取本服务的数据，但在您自己的授权账户内使用记录在案
                        的 API 除外；
                    </li>
                    <li>
                        任何形式的<strong>未经授权的网络渗透</strong>或安全测试，包括端口扫
                        描、漏洞扫描、模糊测试、撞库、暴力破解攻击、拒绝服务攻击、数据拦截，
                        或任何试图访问您无权访问的账户、数据或系统的行为；
                    </li>
                    <li>规避、禁用或探测认证、CAPTCHA、速率限制或其他技术保护措施；</li>
                    <li>
                        批量收集其他用户的个人信息，或以违反《个人信息保护法》（Protection
                        of Personal Information Act）的方式处理从本服务获取的个人信息。
                    </li>
                </ul>
                <p>
                    这些行为不仅是违约行为 — 根据南非法律它们构成刑事犯罪，特别是{" "}
                    <Ext href="https://www.gov.za/documents/cybercrimes-act-19-2020-1-jun-2021-0000">
                        《2020 年第 19 号网络犯罪法》（Cybercrimes Act 19 of 2020）
                    </Ext>
                    （第 2&ndash;7 条及第 11&ndash;12 条：非法访问、非法拦截、非法干扰数据或
                    计算机系统及相关罪行）、
                    <Ext href="https://www.gov.za/documents/electronic-communications-and-transactions-act">
                        《2002 年第 25 号电子通信与交易法》
                    </Ext>
                    （第十三章）以及{" "}
                    <Ext href="https://www.gov.za/documents/protection-personal-information-act">
                        《2013 年第 4 号个人信息保护法》
                    </Ext>
                    （&ldquo;POPIA&rdquo;）。本服务及其内容的版权受《1978 年第 98 号版权法》
                    保护。
                </p>
                <p>
                    如果您从南非境外访问本服务，同等的法律也可能适用于您，包括美国《计算机
                    欺诈与滥用法》（18 U.S.C. § 1030）、英国《1990 年计算机滥用法》，以及{" "}
                    <Ext href="https://www.coe.int/en/web/cybercrime/the-budapest-convention">
                        欧洲委员会《网络犯罪公约》（布达佩斯公约，ETS 第 185 号）
                    </Ext>
                    所确立的罪行。
                </p>
                <p>
                    涉嫌犯罪的行为将被报告给<strong>南非警察局</strong>（包括其重点犯罪调查
                    局），并在涉及个人信息时报告给{" "}
                    <Ext href="https://inforegulator.org.za/">南非信息监管局</Ext>。我们保留
                    保存日志并向执法机构披露的权利，并保留在刑事控告之外寻求民事救济的权利。
                    认为发现了漏洞的安全研究人员不得针对本服务进行测试，而应将其报告至{" "}
                    <Ext href="mailto:support@mail.labnexus.africa">
                        support@mail.labnexus.africa
                    </Ext>
                    。
                </p>
            </Section>

            <Section n={7} title="第三方软件与致谢">
                <p>
                    本服务建立在其他作者和发布者的上游软件之上 — 包括 FastAPI（Sebastián
                    Ramírez）、SQLAlchemy（Michael Bayer）、PostgreSQL Global Development
                    Group、React（Meta Platforms）、Tailwind CSS（Tailwind Labs）、shadcn/ui
                    和 Radix UI、PyEnzyme 与 EnzymeML 规范（EnzymeML 项目及其贡献者）、
                    3Dmol.js（Rego 和 Koes）、Traefik（Traefik Labs）以及 Postal（Krystal
                    Hosting）— 各自受其自身许可证和版权约束。精选的科学引用与致谢列表见{" "}
                    <Link to="/refs" className="text-primary hover:underline">
                        /refs
                    </Link>
                    ；完整的依赖清单和许可证文本随源代码一起提供，位于其
                    &ldquo;third-party licenses&rdquo; 目录中。
                </p>
                <p>
                    任何希望重用、修改或再分发本软件的人，都<strong>独自承担</strong>识别并
                    考虑所有相关方 — 作者以及每一位上游作者和发布者 — 并遵守其各自许可证和
                    引用要求的责任。
                </p>
            </Section>

            <Section n={8} title="隐私与 Cookie">
                <p>
                    个人信息依照 POPIA 处理。本服务仅使用严格必要的 Cookie（会话、同意、主题
                    和 OAuth 状态），详见登录前显示的 Cookie 通知。第三方 OAuth 提供商
                    （Google、Microsoft、ORCID）仅知悉您拥有 LabNexus 账户；他们不会收到您的
                    任何用户内容。数据主体可向{" "}
                    <Ext href="https://inforegulator.org.za/">南非信息监管局</Ext>
                    投诉，并可根据《2000 年第 2 号信息获取促进法》（&ldquo;PAIA&rdquo;）行使
                    获取权。
                </p>
            </Section>

            <Section n={9} title="免责声明">
                <p>
                    本服务&ldquo;<strong>按原样</strong>&rdquo;并&ldquo;
                    <strong>按可用状态</strong>&rdquo;提供，不附带任何明示或暗示的保证，包括
                    对特定用途的适用性、计算结果的准确性或不间断可用性的保证。本服务是一款
                    研究数据管理工具；它不能替代对您的结果进行独立的科学验证，也不为存储特殊
                    个人信息或临床患者数据而设计。对于您的互联网服务提供商、DNS 运营商或其他
                    网络基础设施的跟踪或数据收集行为，以及您自己网络内部的安全，LabNexus
                    概不负责。
                </p>
            </Section>

            <Section n={10} title="责任限制">
                <p>
                    在法律允许的最大范围内 — 且不排除依法不能排除的责任，包括在适用时依据
                    《2008 年第 68 号消费者保护法》产生的责任 — 作者不对因本服务引起或与之
                    相关的任何间接、附带、特殊或后果性损害、数据丢失、研究成果损失或利润损失
                    承担责任。若您对本服务不满意，您唯一的救济是停止使用本服务。
                </p>
            </Section>

            <Section n={11} title="暂停与终止">
                <p>
                    如果您违反本协议 — 尤其是第 6 条 — 或为保护本服务、其用户或其数据所必需，
                    我们可立即暂停或终止您的访问。您可以随时停止使用本服务并请求删除您的账
                    户。第 3、6、7、9、10 和 12 条在协议终止后继续有效。
                </p>
            </Section>

            <Section n={12} title="适用法律与管辖">
                <p>
                    本协议受<strong>南非共和国</strong>法律管辖。双方同意南非法院对因本协议
                    产生的任何争议拥有管辖权，但不影响您居住地的强制性消费者保护规定。
                </p>
            </Section>

            <Section n={13} title="本协议的变更">
                <p>
                    我们可能不时修订本协议。上方的生效日期将随之更新，重大变更将在本服务上
                    公布。变更生效后继续使用本服务即构成对修订后协议的接受。
                </p>
            </Section>

            <Section n={14} title="联系方式">
                <p>
                    有关本协议的问题、关于本软件的许可请求、隐私咨询及漏洞报告，请联系：{" "}
                    <Ext href="mailto:support@mail.labnexus.africa">
                        support@mail.labnexus.africa
                    </Ext>
                    。
                </p>
            </Section>
        </Article>
    );
};

export default EulaChinese;
