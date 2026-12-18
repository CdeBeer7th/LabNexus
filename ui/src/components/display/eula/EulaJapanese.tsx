import { Link } from "react-router-dom";
import { Separator } from "@/components/ui/separator";
import { Article, Ext, Section } from "./shared";

const EulaJapanese = () => {
    return (
        <Article>
            <div className="text-center">
                <h2 className="mb-2 text-3xl font-bold">エンドユーザーライセンス契約</h2>
                <p className="text-muted-foreground">
                    LabNexus — labnexus.space · 発効日：2026 年 8 月 6 日
                </p>
            </div>

            <p className="italic">
                注意：本書は理解の助けとするための非公式翻訳です。本契約の法的拘束力を有する
                唯一の版は英語版です。
            </p>

            <p>
                本エンドユーザーライセンス契約（「<strong>本契約</strong>」）は、お客様
                （「<strong>お客様</strong>」または「<strong>エンドユーザー</strong>」）と、
                実験室情報管理サービス LabNexus の運営者である Coenraad de Beer（「
                <strong>作者</strong>」、「<strong>当方</strong>」）との間の拘束力ある契約で
                す。アカウントの登録、サインイン、またはその他の方法による本サービスの利用を
                もって、お客様は本契約を読み、理解し、これに拘束されることに同意したものと
                みなされます。同意されない場合は、本サービスを利用しないでください。
            </p>

            <Separator />

            <Section n={1} title="定義">
                <ul className="ml-4 flex list-disc flex-col gap-1.5">
                    <li>
                        「<strong>本サービス</strong>」— ホストされている LabNexus アプリ
                        ケーション、および <strong>labnexus.space</strong> と{" "}
                        <strong>labnexus.africa</strong> の各ドメインから提供されるすべての
                        リソース（すべてのサブドメイン、API、メールインフラ、支援システムを
                        含む）。
                    </li>
                    <li>
                        「<strong>本ソフトウェア</strong>」— ソースリポジトリで公開され、
                        BSD 3 条項ライセンス（ソースコードとともに配布される「LICENSE」
                        ファイル）の下で別途ライセンスされる LabNexus のソースコード。
                    </li>
                    <li>
                        「<strong>ユーザーコンテンツ</strong>」— お客様が本サービスにアップ
                        ロードし、または本サービス上で作成するデータ、ファイル、文書
                        （EnzymeML 文書を含む）その他の資料。
                    </li>
                </ul>
            </Section>

            <Section n={2} title="サービス利用ライセンスの付与">
                <p>
                    本契約に従うことを条件として、作者はお客様に対し、適法な研究・教育・
                    実験室データ管理の目的で本サービスにアクセスし利用するための、限定的、
                    個人的、取消可能、非独占的かつ譲渡不能なライセンスを付与します。その他の
                    権利は一切付与されません。本ライセンスは、本サービスの転売、第三者への
                    代行サービスとしての提供、またはアクセス制御やクォータを回避する利用を
                    許可するものではありません。
                </p>
            </Section>

            <Section n={3} title="本サービスはソースコードライセンスの対象外です">
                <p>
                    本ソフトウェアのソースコードは <strong>BSD 3 条項ライセンス</strong>の下
                    で公開されています。同ライセンスはソースコードにのみ適用されます。
                    <strong>
                        本サービス — labnexus.space および labnexus.africa の各ドメイン、
                        その背後のインフラ、およびそこにホストされるすべてのデータ — は、
                        ソースコードライセンスから明示的に除外されており
                    </strong>
                    、専ら本契約に準拠します。BSD 3 条項ライセンスは、その条件（著作権表示
                    と免責条項の保持、および作者名の宣伝目的での不使用）の下でコードの再利用
                    と再頒布を許可しますが、ホストされている本サービスへのアクセス、スクレイ
                    ピング、妨害の権利、また「LabNexus」の名称やブランドを使用する権利は
                    一切付与しません。
                </p>
            </Section>

            <Section n={4} title="アカウントとセキュリティ">
                <ul className="ml-4 flex list-disc flex-col gap-1.5">
                    <li>
                        お客様は正確な登録情報を提供し、認証情報を秘密に保たなければなりま
                        せん。お客様のアカウントの下でのすべての活動について、お客様が責任を
                        負います。
                    </li>
                    <li>
                        アカウントの不正利用が疑われる場合は、遅滞なく{" "}
                        <Ext href="mailto:support@mail.labnexus.africa">
                            support@mail.labnexus.africa
                        </Ext>{" "}
                        まで通知してください。
                    </li>
                    <li>
                        当方は、継続的なアクセスの条件として、多要素認証、CAPTCHA 認証、
                        またはセッションの再認証を要求することがあります。
                    </li>
                </ul>
            </Section>

            <Section n={5} title="ユーザーコンテンツと研究データ">
                <p>
                    ユーザーコンテンツに関するすべての権利はお客様に帰属します。お客様は
                    作者に対し、本サービスの運営に必要な範囲に限り（お客様が開始するワーク
                    スペース共有を含む）、ユーザーコンテンツを保存、処理、送信、表示するため
                    の限定的ライセンスを付与します。お客様は、ユーザーコンテンツが第三者の
                    権利を侵害せず、お客様が処理する権限を持たない個人情報を含まないことを
                    保証します。
                </p>
            </Section>

            <Section n={6} title="利用規範 — スクレイピングおよび不正アクセスの禁止">
                <p>
                    本サービスならびにそのドメインおよびサブドメインにおいて、またはそれらに
                    対して、以下の行為は<strong>固く禁止</strong>されています。
                </p>
                <ul className="ml-4 flex list-disc flex-col gap-1.5">
                    <li>
                        <strong>スクレイパー、クローラー、ハーベスター、スパイダー、ボット
                        </strong>その他の自動化された手段による本サービスのデータへのアクセス
                        または抽出（お客様自身の正規アカウント内で利用する文書化された API
                        を除く）。
                    </li>
                    <li>
                        あらゆる形態の<strong>不正なネットワーク侵入</strong>またはセキュリ
                        ティテスト。ポートスキャン、脆弱性スキャン、ファジング、クレデンシャ
                        ルスタッフィング、総当たり攻撃、サービス妨害（DoS）攻撃、データの
                        傍受、および権限のないアカウント・データ・システムへのアクセスの試み
                        を含みます。
                    </li>
                    <li>
                        認証、CAPTCHA、レート制限その他の技術的保護手段の回避、無効化、
                        探査。
                    </li>
                    <li>
                        他の利用者の個人情報の大量収集、または本サービスから取得した個人情報
                        の Protection of Personal Information Act に反する処理。
                    </li>
                </ul>
                <p>
                    これらの行為は単なる契約違反ではなく、南アフリカ法上の犯罪です。特に{" "}
                    <Ext href="https://www.gov.za/documents/cybercrimes-act-19-2020-1-jun-2021-0000">
                        2020 年サイバー犯罪法（Cybercrimes Act 19 of 2020）
                    </Ext>
                    （第 2〜7 条および第 11〜12 条：不正アクセス、不正傍受、データまたはコン
                    ピュータシステムへの不正干渉および関連犯罪）、
                    <Ext href="https://www.gov.za/documents/electronic-communications-and-transactions-act">
                        2002 年電子通信取引法（第 25 号）
                    </Ext>
                    （第 XIII 章）、および{" "}
                    <Ext href="https://www.gov.za/documents/protection-personal-information-act">
                        2013 年個人情報保護法（第 4 号）
                    </Ext>
                    （「POPIA」）が適用されます。本サービスおよびそのコンテンツの著作権は
                    1978 年著作権法（第 98 号）により保護されています。
                </p>
                <p>
                    南アフリカ国外から本サービスにアクセスする場合、同等の法律が適用されるこ
                    とがあります。米国のコンピュータ詐欺・不正利用防止法（18 U.S.C. §
                    1030）、英国の 1990 年コンピュータ不正使用法、および{" "}
                    <Ext href="https://www.coe.int/en/web/cybercrime/the-budapest-convention">
                        欧州評議会サイバー犯罪条約（ブダペスト条約、ETS 第 185 号）
                    </Ext>
                    が定める犯罪などが含まれます。
                </p>
                <p>
                    犯罪の疑いがある行為は、<strong>南アフリカ警察庁</strong>（重大犯罪捜査局
                    を含む）に通報され、個人情報が関係する場合には{" "}
                    <Ext href="https://inforegulator.org.za/">
                        南アフリカ情報規制局（Information Regulator）
                    </Ext>
                    にも報告されます。当方は、ログを保全して法執行機関に開示する権利、および
                    刑事告発に加えて民事上の救済を求める権利を留保します。脆弱性を発見したと
                    考えるセキュリティ研究者は、本サービスに対してそれを試験してはならず、
                    代わりに{" "}
                    <Ext href="mailto:support@mail.labnexus.africa">
                        support@mail.labnexus.africa
                    </Ext>{" "}
                    まで報告してください。
                </p>
            </Section>

            <Section n={7} title="サードパーティソフトウェアと帰属表示">
                <p>
                    本サービスは、他の作者・発行者による上流ソフトウェアの上に構築されていま
                    す。FastAPI（Sebastián Ramírez）、SQLAlchemy（Michael Bayer）、
                    PostgreSQL Global Development Group、React（Meta Platforms）、Tailwind
                    CSS（Tailwind Labs）、shadcn/ui と Radix UI、PyEnzyme と EnzymeML 仕様
                    （EnzymeML プロジェクトおよび貢献者）、3Dmol.js（Rego &amp; Koes）、
                    Traefik（Traefik Labs）、Postal（Krystal Hosting）などが含まれ、それぞれ
                    独自のライセンスと著作権に従います。科学的な引用とクレジットの一覧は{" "}
                    <Link to="/refs" className="text-primary hover:underline">
                        /refs
                    </Link>{" "}
                    で確認できます。完全な依存関係の一覧とライセンス本文は、ソースコードの
                    「third-party licenses」ディレクトリに同梱されています。
                </p>
                <p>
                    本ソフトウェアの再利用、改変、再頒布を希望する者は、影響を受けるすべての
                    当事者 — 作者およびすべての上流の作者・発行者 — を特定して考慮し、その
                    各ライセンスおよび引用要件を遵守する<strong>単独の責任</strong>を負いま
                    す。
                </p>
            </Section>

            <Section n={8} title="プライバシーとクッキー">
                <p>
                    個人情報は POPIA に従って処理されます。本サービスは、サインイン前に表示
                    されるクッキー通知に記載のとおり、厳密に必要なクッキー（セッション、
                    同意、テーマ、OAuth 状態）のみを使用します。サードパーティの OAuth プロ
                    バイダー（Google、Microsoft、ORCID）が知り得るのは、お客様が LabNexus
                    アカウントを保有しているという事実のみであり、ユーザーコンテンツは一切
                    提供されません。データ主体は{" "}
                    <Ext href="https://inforegulator.org.za/">情報規制局</Ext>
                    に苦情を申し立てることができ、2000 年情報アクセス促進法（第 2 号、
                    「PAIA」）に基づくアクセス権を行使できます。
                </p>
            </Section>

            <Section n={9} title="免責事項">
                <p>
                    本サービスは「<strong>現状のまま</strong>」かつ「<strong>提供可能な範囲
                    で</strong>」提供され、特定目的への適合性、計算結果の正確性、中断のない
                    可用性を含め、明示黙示を問わずいかなる保証も伴いません。本サービスは研究
                    データ管理ツールであり、お客様の結果の独立した科学的検証に代わるものでは
                    なく、特別な個人情報や臨床患者データの保存を目的として設計されていませ
                    ん。LabNexus は、お客様のインターネットサービスプロバイダー、DNS 事業者
                    その他のネットワークインフラによる追跡やデータ収集、およびお客様自身の
                    ネットワーク内のセキュリティについて責任を負いません。
                </p>
            </Section>

            <Section n={10} title="責任の制限">
                <p>
                    法律で認められる最大限の範囲において — かつ、適用される場合の 2008 年
                    消費者保護法（第 68 号）に基づく責任など、法律上排除できない責任を排除
                    することなく — 作者は、本サービスに起因または関連して生じる間接的、
                    付随的、特別または結果的損害、データの喪失、研究成果の喪失、利益の喪失
                    について責任を負いません。本サービスにご不満がある場合の唯一の救済手段
                    は、その利用を中止することです。
                </p>
            </Section>

            <Section n={11} title="利用停止および契約終了">
                <p>
                    お客様が本契約 — 特に第 6 条 — に違反した場合、または本サービス、その
                    利用者もしくはそのデータの保護のために必要な場合、当方は直ちにお客様の
                    アクセスを停止または終了することがあります。お客様はいつでも本サービスの
                    利用を中止し、アカウントの削除を請求できます。第 3、6、7、9、10、12 条は
                    契約終了後も存続します。
                </p>
            </Section>

            <Section n={12} title="準拠法および裁判管轄">
                <p>
                    本契約は<strong>南アフリカ共和国</strong>の法律に準拠します。両当事者
                    は、本契約から生じるあらゆる紛争について南アフリカの裁判所の管轄に服する
                    ことに同意します。ただし、お客様の居住地の強行的な消費者保護規定を妨げる
                    ものではありません。
                </p>
            </Section>

            <Section n={13} title="本契約の変更">
                <p>
                    当方は本契約を随時改訂することがあります。その際は上記の発効日が更新さ
                    れ、重要な変更は本サービス上で告知されます。変更の発効後に本サービスの
                    利用を継続した場合、改訂後の契約に同意したものとみなされます。
                </p>
            </Section>

            <Section n={14} title="お問い合わせ">
                <p>
                    本契約に関するご質問、本ソフトウェアに関する許諾のご依頼、プライバシーに
                    関するお問い合わせ、脆弱性のご報告は次までお願いします：{" "}
                    <Ext href="mailto:support@mail.labnexus.africa">
                        support@mail.labnexus.africa
                    </Ext>
                    。
                </p>
            </Section>
        </Article>
    );
};

export default EulaJapanese;
