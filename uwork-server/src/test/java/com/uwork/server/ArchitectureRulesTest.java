package com.uwork.server;

import com.tngtech.archunit.base.DescribedPredicate;
import com.tngtech.archunit.core.domain.JavaClass;
import com.tngtech.archunit.core.importer.ImportOption;
import com.tngtech.archunit.junit.AnalyzeClasses;
import com.tngtech.archunit.junit.ArchTest;
import com.tngtech.archunit.lang.ArchRule;
import com.tngtech.archunit.library.dependencies.SlicesRuleDefinition;
import com.tngtech.archunit.lang.syntax.ArchRuleDefinition;
import org.springframework.web.servlet.HandlerInterceptor;

/**
 * 服务端包边界护栏（包结构整改计划 §3；登记于 architecture.md §13.6）。
 *
 * <p>只分析主源码（DoNotIncludeTests）：测试对生产类的直接引用不计违规。
 * T1～T4 曾以 FreezingArchRule 冻结 2026-11-29 现状违规并随移动解冻；至 T5 违规清零，
 * 本测试即普通规则，纳入 make cloud-test 门禁（无白名单、无冻结项）。
 *
 * <p>所有包匹配锚定 com.uwork.server：裸模式（如 ..dao..、..service..）会撞上第三方包
 * （org.springframework.dao、com.wechat.pay.java.service），产生假违规。
 */
@AnalyzeClasses(packages = "com.uwork.server", importOptions = ImportOption.DoNotIncludeTests.class)
class ArchitectureRulesTest {

    private static final String ROOT = "com.uwork.server";

    /** 顶层类谓词：内嵌类型（DTO record、内部配置等）随外部类命名，不在规则四约束面。 */
    private static final DescribedPredicate<JavaClass> TOP_LEVEL =
            new DescribedPredicate<>("top level classes") {
                @Override
                public boolean test(JavaClass clazz) {
                    return clazz.isTopLevelClass();
                }
            };

    /**
     * 规则一：上下文切片无环。切片＝com.uwork.server 顶层包（common、config、五个业务上下文）。
     */
    @ArchTest
    static final ArchRule contextSlicesAreFreeOfCycles =             SlicesRuleDefinition.slices().matching(ROOT + ".(*)..").should().beFreeOfCycles();

    /**
     * 规则二 a：controller 不被任何层访问——包外任何类不得依赖 controller 包。
     */
    @ArchTest
    static final ArchRule controllersAreNotAccessedByOtherLayers =             ArchRuleDefinition.noClasses().that().resideOutsideOfPackage(ROOT + "..controller..")
                    .should().dependOnClassesThat().resideInAPackage(ROOT + "..controller..");

    /**
     * 规则二 b：dao 只被 service 与 manager 访问（dao 同层互引放行）。
     */
    @ArchTest
    static final ArchRule daosAreOnlyAccessedByServiceAndManager =             ArchRuleDefinition.noClasses().that().resideOutsideOfPackage(ROOT + "..service..")
                    .and().resideOutsideOfPackage(ROOT + "..manager..")
                    .and().resideOutsideOfPackage(ROOT + "..dao..")
                    .should().dependOnClassesThat().resideInAPackage(ROOT + "..dao..");

    /**
     * 规则二 c：service 只被 controller、service（同层协作）与 manager 访问。
     * 手册语义下 service 内聚协作放行；字面「只被 controller 访问」会冻结出全量 service 互调假违规，
     * 无法随移动清零，故按可清零口径落。应用入口类 UworkServerApplication（根包，非分层组件，
     * 启动装配天然跨上下文）按类名结构性豁免（执行审核记录 §7.3 留痕）。
     */
    @ArchTest
    static final ArchRule servicesAreOnlyAccessedByUpperLayers =             ArchRuleDefinition.noClasses().that().resideOutsideOfPackage(ROOT + "..controller..")
                    .and().resideOutsideOfPackage(ROOT + "..service..")
                    .and().resideOutsideOfPackage(ROOT + "..manager..")
                    .and(new com.tngtech.archunit.base.DescribedPredicate<com.tngtech.archunit.core.domain.JavaClass>("应用入口类豁免") {
                    @Override
                    public boolean test(com.tngtech.archunit.core.domain.JavaClass c) {
                        return !c.getSimpleName().equals("UworkServerApplication");
                    }
                })
                    .should().dependOnClassesThat().resideInAPackage(ROOT + "..service..");

    /**
     * 规则三：common 与 config 不依赖业务上下文。
     */
    @ArchTest
    static final ArchRule commonAndConfigDoNotDependOnContexts =             ArchRuleDefinition.noClasses().that().resideInAnyPackage(ROOT + "..common..", ROOT + "..config..")
                    .should().dependOnClassesThat().resideInAnyPackage(
                            ROOT + "..identity..", ROOT + "..commerce..", ROOT + "..modelgateway..",
                            ROOT + "..catalog..", ROOT + "..platform..");

    /**
     * 规则四 a：controller 包内顶层类以 Controller 结尾；HandlerInterceptor 实现是 Web 组件而非
     * Controller，按接口结构性豁免；内嵌类型（DTO record 等）随外部类命名，不在约束面。
     * T1 时分层包尚未建立，允许空匹配。
     */
    @ArchTest
    static final ArchRule controllerPackageClassesEndWithController =             ArchRuleDefinition.classes()
                    .that().resideInAPackage(ROOT + "..controller..")
                    .and().areNotAssignableTo(HandlerInterceptor.class)
                    .and(TOP_LEVEL)
                    .should().haveSimpleNameEndingWith("Controller")
                    .allowEmptyShould(true);

    /**
     * 规则四 b：dao 包内顶层类以 Repository 或 DO 结尾（仓库与领域模型）；内嵌类型随外部类。同上允许空匹配。
     */
    @ArchTest
    static final ArchRule daoPackageClassesEndWithRepositoryOrDO =             ArchRuleDefinition.classes()
                    .that().resideInAPackage(ROOT + "..dao..")
                    .and(TOP_LEVEL)
                    .should().haveSimpleNameEndingWith("Repository")
                    .orShould().haveSimpleNameEndingWith("DO")
                    .allowEmptyShould(true);
}
