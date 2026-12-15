pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
        // Onyx (BOOX) SDK — coordinates filled in from the verified repo.
        maven { url = uri("https://repo.boox.com/repository/maven-public/") }
    }
}
rootProject.name = "MakerPlaceBoox"
include(":app")
