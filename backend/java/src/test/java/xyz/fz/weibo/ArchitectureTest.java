package xyz.fz.weibo;

import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.methods;
import static com.tngtech.archunit.library.Architectures.layeredArchitecture;

import com.fasterxml.jackson.annotation.JsonAnyGetter;
import com.fasterxml.jackson.annotation.JsonAnySetter;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonGetter;
import com.fasterxml.jackson.annotation.JsonSetter;
import com.fasterxml.jackson.annotation.JsonValue;
import com.tngtech.archunit.core.domain.JavaClass;
import com.tngtech.archunit.core.domain.JavaMethod;
import com.tngtech.archunit.core.domain.JavaModifier;
import com.tngtech.archunit.core.importer.Location;
import com.tngtech.archunit.junit.AnalyzeClasses;
import com.tngtech.archunit.junit.ArchTest;
import com.tngtech.archunit.junit.LocationProvider;
import com.tngtech.archunit.lang.ArchCondition;
import com.tngtech.archunit.lang.ArchRule;
import com.tngtech.archunit.lang.ConditionEvents;
import com.tngtech.archunit.lang.SimpleConditionEvent;
import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import java.lang.annotation.Annotation;
import java.util.List;
import java.util.Set;
import org.springframework.context.annotation.Bean;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RequestMapping;

@AnalyzeClasses(locations = ArchitectureTest.ProductionClasses.class)
class ArchitectureTest {

    private static final List<Class<? extends Annotation>> FRAMEWORK_ENTRY_ANNOTATIONS =
            List.of(
                    RequestMapping.class,
                    ExceptionHandler.class,
                    Bean.class,
                    Scheduled.class,
                    EventListener.class,
                    PostConstruct.class,
                    PreDestroy.class,
                    JsonCreator.class,
                    JsonValue.class,
                    JsonGetter.class,
                    JsonSetter.class,
                    JsonAnyGetter.class,
                    JsonAnySetter.class);

    @ArchTest
    static final ArchRule layer_dependencies_follow_the_application_flow =
            layeredArchitecture()
                    .consideringOnlyDependenciesInLayers()
                    .layer("Controller")
                    .definedBy("xyz.fz.weibo.controller..")
                    .layer("Task")
                    .definedBy("xyz.fz.weibo.task..")
                    .layer("Service")
                    .definedBy("xyz.fz.weibo.service..")
                    .layer("API")
                    .definedBy("xyz.fz.weibo.api..")
                    .layer("Client")
                    .definedBy("xyz.fz.weibo.client..")
                    .layer("Repository")
                    .definedBy("xyz.fz.weibo.repository..")
                    .layer("Entity")
                    .definedBy("xyz.fz.weibo.entity..")
                    .layer("Domain")
                    .definedBy("xyz.fz.weibo.domain..")
                    .layer("Model")
                    .definedBy("xyz.fz.weibo.model..")
                    .layer("Exception")
                    .definedBy("xyz.fz.weibo.exception..")
                    .whereLayer("Controller")
                    .mayOnlyAccessLayers("Service", "API", "Client", "Domain", "Model", "Exception")
                    .whereLayer("Task")
                    .mayOnlyAccessLayers("Service", "API", "Client", "Domain")
                    .whereLayer("Service")
                    .mayOnlyAccessLayers(
                            "API", "Client", "Repository", "Entity", "Domain", "Model", "Exception")
                    .whereLayer("API")
                    .mayOnlyAccessLayers("Client", "Domain", "Model", "Exception")
                    .whereLayer("Repository")
                    .mayOnlyAccessLayers("Entity")
                    .whereLayer("Model")
                    .mayOnlyAccessLayers("Client")
                    .whereLayer("Client")
                    .mayNotAccessAnyLayer()
                    .whereLayer("Entity")
                    .mayNotAccessAnyLayer()
                    .whereLayer("Domain")
                    .mayNotAccessAnyLayer()
                    .whereLayer("Exception")
                    .mayNotAccessAnyLayer();

    @ArchTest
    static final ArchRule production_methods_must_be_used = methods().should(beUsedInProduction());

    private static ArchCondition<JavaMethod> beUsedInProduction() {
        return new ArchCondition<>("be called by production code or be a framework entry point") {
            @Override
            public void check(JavaMethod method, ConditionEvents events) {
                if (isIgnoredOrEntryPoint(method)) {
                    return;
                }
                boolean calledByOther =
                        method.getAccessesToSelf().stream()
                                .anyMatch(access -> !access.getOrigin().equals(method));
                if (!calledByOther) {
                    events.add(
                            SimpleConditionEvent.violated(
                                    method, "Unused production method: " + method.getFullName()));
                }
            }
        };
    }

    private static boolean isIgnoredOrEntryPoint(JavaMethod method) {
        Set<JavaModifier> modifiers = method.getModifiers();
        if (modifiers.contains(JavaModifier.SYNTHETIC) || modifiers.contains(JavaModifier.BRIDGE)) {
            return true;
        }
        if (isMainMethod(method)
                || isObjectMethod(method)
                || isEnumBuiltIn(method)
                || isRecordAccessor(method)
                || isVisibleForTestingHook(method)) {
            return true;
        }
        for (Class<? extends Annotation> annotation : FRAMEWORK_ENTRY_ANNOTATIONS) {
            if (method.isMetaAnnotatedWith(annotation)) {
                return true;
            }
        }
        return overridesSupertypeMethod(method);
    }

    private static boolean isMainMethod(JavaMethod method) {
        return "main".equals(method.getName())
                && method.getModifiers().contains(JavaModifier.PUBLIC)
                && method.getModifiers().contains(JavaModifier.STATIC)
                && method.getRawParameterTypes().size() == 1
                && method.getRawParameterTypes().getFirst().isEquivalentTo(String[].class);
    }

    private static boolean isObjectMethod(JavaMethod method) {
        String name = method.getName();
        int params = method.getRawParameterTypes().size();
        return ("equals".equals(name)
                        && params == 1
                        && method.getRawParameterTypes().getFirst().isEquivalentTo(Object.class))
                || ("hashCode".equals(name) && params == 0)
                || ("toString".equals(name) && params == 0)
                || ("clone".equals(name) && params == 0);
    }

    private static boolean isEnumBuiltIn(JavaMethod method) {
        if (!method.getOwner().isEnum()) {
            return false;
        }
        String name = method.getName();
        int params = method.getRawParameterTypes().size();
        return ("values".equals(name) && params == 0)
                || ("valueOf".equals(name)
                        && params == 1
                        && method.getRawParameterTypes().getFirst().isEquivalentTo(String.class));
    }

    private static boolean isRecordAccessor(JavaMethod method) {
        JavaClass owner = method.getOwner();
        return owner.isRecord()
                && !method.getModifiers().contains(JavaModifier.STATIC)
                && method.getRawParameterTypes().isEmpty()
                && owner.tryGetField(method.getName())
                        .map(field -> !field.getModifiers().contains(JavaModifier.STATIC))
                        .orElse(false);
    }

    private static boolean isVisibleForTestingHook(JavaMethod method) {
        return method.isAnnotatedWith(VisibleForTesting.class)
                && !method.getModifiers().contains(JavaModifier.PUBLIC);
    }

    private static boolean overridesSupertypeMethod(JavaMethod method) {
        Set<JavaModifier> modifiers = method.getModifiers();
        if (modifiers.contains(JavaModifier.STATIC) || modifiers.contains(JavaModifier.PRIVATE)) {
            return false;
        }
        JavaClass owner = method.getOwner();
        for (JavaClass superclass : owner.getAllRawSuperclasses()) {
            if (superclass.isEquivalentTo(Object.class)) {
                continue;
            }
            if (declaresCompatibleMethod(superclass, method)) {
                return true;
            }
        }
        for (JavaClass iface : owner.getAllRawInterfaces()) {
            if (declaresCompatibleMethod(iface, method)) {
                return true;
            }
        }
        return false;
    }

    private static boolean declaresCompatibleMethod(JavaClass type, JavaMethod method) {
        return type.getMethods().stream()
                .anyMatch(candidate ->
                        !candidate.getModifiers().contains(JavaModifier.PRIVATE)
                                && !candidate.getModifiers().contains(JavaModifier.STATIC)
                                && candidate.getName().equals(method.getName())
                                && candidate
                                        .getRawParameterTypes()
                                        .equals(method.getRawParameterTypes()));
    }

    static class ProductionClasses implements LocationProvider {
        @Override
        public Set<Location> get(Class<?> testClass) {
            return Set.of(
                    Location.of(
                            WeiboApplication.class
                                    .getProtectionDomain()
                                    .getCodeSource()
                                    .getLocation()));
        }
    }
}
