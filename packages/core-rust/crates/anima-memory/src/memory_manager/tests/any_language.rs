use super::*;

/// The same three notes and question in scripts the engine has no list for.
#[test]
fn a_rare_shared_word_finds_the_note_in_any_script() {
    for (question, answer, others) in [
        (
            "Wo steht das Fahrrad von Lena?",
            "Das Fahrrad steht im Keller.",
            ["Das Treffen ist am Montag.", "Der Kuchen ist von Oma."],
        ),
        (
            "मेरी साइकिल कहाँ है?",
            "साइकिल गैरेज में रखी है।",
            ["बैठक सोमवार को है।", "चाय रसोई में है।"],
        ),
        (
            "أين الدراجة؟",
            "الدراجة في المرآب.",
            ["الاجتماع يوم الاثنين.", "الشاي في المطبخ."],
        ),
        (
            "จักรยานอยู่ที่ไหน",
            "เก็บจักรยานไว้ในโรงรถ",
            ["ประชุมวันจันทร์", "ชาเขียวหมดแล้ว"],
        ),
        (
            "自行车在哪里？",
            "自行车放在车库。",
            ["会议在星期一。", "绿茶喝完了。"],
        ),
    ] {
        let mut manager = MemoryManager::new();
        for text in others {
            add_memory(&mut manager, base(|m| m.content = text.into()));
        }
        let target = add_memory(&mut manager, base(|m| m.content = answer.into()));
        let hits = manager.recall_for_chat(
            question,
            "agent-1",
            None,
            MemoryRecallOptions::default(),
            None,
            |_| true,
        );
        assert_eq!(hits[0].memory.id, target.id, "{question}");
    }
}

#[test]
fn meaning_finds_a_note_that_shares_no_word() {
    let mut manager = MemoryManager::new();
    let notes = [
        ("Kami tinggal di Ipoh.", 0.91),
        ("The printer is out of ink.", 0.80),
        ("La reunión es el martes.", 0.79),
        ("The garden gate squeaks.", 0.78),
    ]
    .map(|(text, score)| {
        let memory = add_memory(&mut manager, base(|m| m.content = text.into()));
        VectorMemoryHit {
            memory_id: memory.id,
            score,
        }
    });
    let index = StaticVectorIndex {
        hits: notes.to_vec(),
    };
    let context = manager.select_context_with_vector_index(
        context_options("Which city is home?", 2),
        Some(&index),
        |_| true,
    );
    assert_eq!(context.len(), 2);
    assert_eq!(context[0].id, notes[0].memory_id);
}

#[test]
fn forms_of_a_word_match_by_their_shared_beginning() {
    for (question, note) in [
        ("Any travelling soon?", "Travelled to Oslo in May."),
        ("¿Dónde trabajo?", "Trabajan cerca del puerto."),
    ] {
        let mut manager = MemoryManager::new();
        add_memory(
            &mut manager,
            base(|m| m.content = "Blue ink ran out.".into()),
        );
        let target = add_memory(&mut manager, base(|m| m.content = note.into()));
        let context = manager.select_context(context_options(question, 6), |_| true);
        assert_eq!(context[0].id, target.id, "{question}");
    }
}
