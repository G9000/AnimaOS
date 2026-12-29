# cmake-rs can replace the Visual Studio release flags with only runtime flags.
# whisper.cpp calls project() twice. Keep existing optimization choices intact.
if(MSVC)
    foreach(lang IN ITEMS C CXX)
        if(NOT DEFINED ENV{CMAKE_${lang}_FLAGS_RELEASE}
           AND NOT "${CMAKE_${lang}_FLAGS} ${CMAKE_${lang}_FLAGS_RELEASE}" MATCHES "(^|[ \t])[-/]O[d0123xst]([ \t]|$)")
            string(APPEND CMAKE_${lang}_FLAGS_RELEASE " /O2 /Ob2 /DNDEBUG")
        endif()
    endforeach()
endif()
